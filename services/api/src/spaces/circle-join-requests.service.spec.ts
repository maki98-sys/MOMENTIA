import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { CircleJoinRequestsService } from './circle-join-requests.service';

describe('CircleJoinRequestsService', () => {
  const transaction = jest.fn();
  const db = { transaction } as unknown as DatabaseService;
  const service = new CircleJoinRequestsService(db);

  beforeEach(() => transaction.mockReset());

  const useClient = (clientQuery: jest.Mock) => {
    transaction.mockImplementationOnce((work: (client: unknown) => Promise<unknown>) => work({ query: clientQuery }));
  };

  it('creates a request only for an active approval circle and non-member', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }) // active account
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'circle-1', join_policy: 'approval' }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'request-1', status: 'pending' }] });
    useClient(q);
    await expect(service.create('user-1', 'circle-1')).resolves.toMatchObject({ id: 'request-1', status: 'pending' });
    expect(q).toHaveBeenCalledTimes(6);
    expect(q.mock.calls[1][0]).toContain("c.join_policy");
    expect(q.mock.calls[3][0]).toContain('user_blocks');
  });

  it('rejects a duplicate pending request', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ join_policy: 'approval' }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'request-1', status: 'pending' }] });
    useClient(q);
    await expect(service.create('user-1', 'circle-1')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not expose circles that are invite-only or inaccessible', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ join_policy: 'invite' }] });
    useClient(q);
    await expect(service.create('user-1', 'circle-1')).rejects.toBeInstanceOf(BadRequestException);
    const q2 = jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [] }).mockResolvedValueOnce({ rowCount: 1, rows: [{}] }).mockResolvedValueOnce({ rowCount: 0, rows: [] });
    useClient(q2);
    await expect(service.create('user-1', 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('approves a pending request and creates the membership atomically', async () => {
    const requestId = '11111111-1111-4111-8111-111111111111';
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ role: 'owner' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: requestId, requester_id: 'requester-1', status: 'pending' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ status: 'approved' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] });
    useClient(q);
    await expect(service.respond('owner-1', 'circle-1', requestId, 'approve')).resolves.toMatchObject({ status: 'approved' });
    expect(q).toHaveBeenCalledTimes(8);
    expect(q.mock.calls[5][0]).toContain('INSERT INTO space_memberships');
    expect(q.mock.calls[7][0]).toContain('space_audit_events');
  });

  it('rejects invalid decisions and malformed request IDs before database access', async () => {
    await expect(service.respond('owner-1', 'circle-1', 'bad-id', 'approve')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.respond('owner-1', 'circle-1', '11111111-1111-4111-8111-111111111111', 'maybe')).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('prevents non-moderators from reviewing requests', async () => {
    const q = jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [] }).mockResolvedValueOnce({ rowCount: 0, rows: [] });
    useClient(q);
    await expect(service.respond('member-1', 'circle-1', '11111111-1111-4111-8111-111111111111', 'reject'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(q).toHaveBeenCalledTimes(1);
  });

  it('cancels only the request owner pending request', async () => {
    const requestId = '11111111-1111-4111-8111-111111111111';
    const q = jest.fn().mockResolvedValueOnce({ rowCount: 1, rows: [] }).mockResolvedValueOnce({ rowCount: 1, rows: [{ id: requestId, status: 'cancelled' }] });
    useClient(q);
    await expect(service.cancel('user-1', 'circle-1', requestId)).resolves.toMatchObject({ status: 'cancelled' });
    expect(q.mock.calls[0][0]).toContain("r.requester_id=$3");
    expect(q.mock.calls[0][0]).toContain("r.status='pending'");
  });

  it('returns only pending requests to active circle moderators', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // authorization lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ role: 'admin' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'request-1' }] });
    useClient(q);
    await expect(service.list('admin-1', 'circle-1')).resolves.toEqual([{ id: 'request-1' }]);
    expect(q.mock.calls[1][0]).toContain("r.status='pending'");
    expect(q.mock.calls[1][0]).toContain('user_blocks');
  });
});
