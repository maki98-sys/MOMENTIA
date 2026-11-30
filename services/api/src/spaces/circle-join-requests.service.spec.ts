import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service';
import { CircleJoinRequestsService } from './circle-join-requests.service';

describe('CircleJoinRequestsService', () => {
  const transaction = jest.fn();
  const service = new CircleJoinRequestsService({ transaction } as unknown as DatabaseService);
  beforeEach(() => transaction.mockReset());

  const useClient = (query: jest.Mock) => {
    transaction.mockImplementationOnce((work: (client: unknown) => Promise<unknown>) => work({ query }));
  };

  it('creates a request for an active approval circle when not a member or blocked', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }) // account
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ join_policy: 'approval' }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // membership
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // blocks
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // duplicate
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'request-1', status: 'pending' }] });
    useClient(q);
    await expect(service.create('user-1', 'circle-1')).resolves.toMatchObject({ id: 'request-1', status: 'pending' });
    expect(q).toHaveBeenCalledTimes(7);
    expect(q.mock.calls[4][0]).toContain('user_blocks');
  });

  it('rejects duplicate pending requests', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ join_policy: 'approval' }] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'request-1' }] });
    useClient(q);
    await expect(service.create('user-1', 'circle-1')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects invite-only circles and hides inaccessible circles', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ join_policy: 'invite' }] });
    useClient(q);
    await expect(service.create('user-1', 'circle-1')).rejects.toBeInstanceOf(BadRequestException);
    const q2 = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    useClient(q2);
    await expect(service.create('user-1', 'missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('approves a pending request and inserts membership in the same transaction', async () => {
    const requestId = '11111111-1111-4111-8111-111111111111';
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // lock
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ role: 'owner' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ requester_id: 'requester-1', status: 'pending' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{}] }) // requester active
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // blocks
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // prior membership
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // membership insert
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ status: 'approved' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }); // audit
    useClient(q);
    await expect(service.respond('owner-1', 'circle-1', requestId, 'approve')).resolves.toMatchObject({ status: 'approved' });
    expect(q).toHaveBeenCalledTimes(9);
    expect(q.mock.calls[6][0]).toContain('INSERT INTO space_memberships');
    expect(q.mock.calls[8][0]).toContain('space_audit_events');
  });

  it('rejects invalid decisions and malformed request IDs before database access', async () => {
    await expect(service.respond('owner-1', 'circle-1', 'bad-id', 'approve')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.respond('owner-1', 'circle-1', '11111111-1111-4111-8111-111111111111', 'maybe')).rejects.toBeInstanceOf(BadRequestException);
    expect(transaction).not.toHaveBeenCalled();
  });

  it('prevents non-moderators from reviewing requests', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] });
    useClient(q);
    await expect(service.respond('member-1', 'circle-1', '11111111-1111-4111-8111-111111111111', 'reject'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(q).toHaveBeenCalledTimes(2);
  });

  it('cancels only the requester own pending request', async () => {
    const requestId = '11111111-1111-4111-8111-111111111111';
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: requestId, status: 'cancelled' }] });
    useClient(q);
    await expect(service.cancel('user-1', 'circle-1', requestId)).resolves.toMatchObject({ status: 'cancelled' });
    expect(q.mock.calls[1][0]).toContain('r.requester_id=$3');
    expect(q.mock.calls[1][0]).toContain("r.status='pending'");
  });

  it('lists pending requests only to active moderators', async () => {
    const q = jest.fn()
      .mockResolvedValueOnce({ rowCount: 1, rows: [] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ role: 'admin' }] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [{ id: 'request-1' }] });
    useClient(q);
    await expect(service.list('admin-1', 'circle-1')).resolves.toEqual([{ id: 'request-1' }]);
    expect(q.mock.calls[2][0]).toContain("r.status='pending'");
    expect(q.mock.calls[2][0]).toContain('user_blocks');
  });
});
