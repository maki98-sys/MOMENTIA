import { BillingService } from './billing.service';
import { DatabaseService } from '../database/database.service';

describe('BillingService', () => {
  let service: BillingService;
  let db: jest.Mocked<Pick<DatabaseService, 'query'>>;

  beforeEach(() => {
    db = { query: jest.fn() } as unknown as jest.Mocked<Pick<DatabaseService, 'query'>>;
    service = new BillingService(db as unknown as DatabaseService);
  });

  it('lists public plans in database order', async () => {
    const plans = [{ code: 'free' }, { code: 'pro' }];
    db.query.mockResolvedValue({ rows: plans, rowCount: 2 } as never);
    await expect(service.listPlans()).resolves.toEqual(plans);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('WHERE is_public=true'));
  });

  it('returns null when no entitlement plan matches', async () => {
    db.query.mockResolvedValue({ rows: [], rowCount: 0 } as never);
    await expect(service.getEntitlements('user-1')).resolves.toBeNull();
  });

  it('calculates remaining quota and usage percentage', async () => {
    db.query.mockResolvedValue({
      rows: [{
        storage_quota_bytes: '1000',
        used_bytes: '250',
        asset_count: 3,
        pending_bytes: '50',
        ready_bytes: '200',
        features: { albums: true },
      }],
      rowCount: 1,
    } as never);
    await expect(service.getEntitlements('user-1')).resolves.toMatchObject({
      storage_quota_bytes: '1000',
      used_bytes: '250',
      remaining_bytes: '750',
      asset_count: 3,
      pending_bytes: '50',
      ready_bytes: '200',
      storage_usage_percent: 25,
      features: { albums: true },
    });
  });

  it('does not return a negative remaining quota when usage exceeds quota', async () => {
    db.query.mockResolvedValue({
      rows: [{
        storage_quota_bytes: '100',
        used_bytes: '150',
        asset_count: '4',
        pending_bytes: '0',
        ready_bytes: '150',
        features: null,
      }],
      rowCount: 1,
    } as never);
    await expect(service.getEntitlements('user-1')).resolves.toMatchObject({
      remaining_bytes: '0',
      storage_usage_percent: 100,
      features: {},
    });
  });

  it('handles a zero-byte quota without division by zero', async () => {
    db.query.mockResolvedValue({
      rows: [{
        storage_quota_bytes: '0',
        used_bytes: '0',
        asset_count: 0,
        pending_bytes: '0',
        ready_bytes: '0',
      }],
      rowCount: 1,
    } as never);
    await expect(service.getEntitlements('user-1')).resolves.toMatchObject({
      remaining_bytes: '0',
      storage_usage_percent: 0,
    });
  });

  it('lists only the current user subscriptions', async () => {
    const subscriptions = [{ id: 'sub-1' }];
    db.query.mockResolvedValue({ rows: subscriptions, rowCount: 1 } as never);
    await expect(service.listMySubscriptions('user-1')).resolves.toEqual(subscriptions);
    expect(db.query).toHaveBeenCalledWith(expect.stringContaining('WHERE us.user_id=$1'), ['user-1']);
  });
  
  it('defaults missing plan features to an empty object', async () => {
    db.query.mockResolvedValue({
      rows: [{
        storage_quota_bytes: '500',
        used_bytes: '125',
        asset_count: 1,
        pending_bytes: '0',
        ready_bytes: '125',
        features: undefined,
      }],
      rowCount: 1,
    } as never);

    await expect(service.getEntitlements('user-1')).resolves.toMatchObject({
      features: {},
      storage_usage_percent: 25,
      remaining_bytes: '375',
    });
    expect(db.query).toHaveBeenCalledWith(expect.any(String), ['user-1']);
  });
  
  it('returns null when the database omits rowCount and returns no entitlement rows', async () => {
    db.query.mockResolvedValue({ rows: [], rowCount: null } as never);
    await expect(service.getEntitlements('user-1')).resolves.toBeNull();
  });


  it('requires moderator authorization for aggregate billing operations metrics', async () => {
    const previous=process.env.MOMENTIA_MODERATOR_USER_IDS;
    delete process.env.MOMENTIA_MODERATOR_USER_IDS;
    try {
      await expect(service.getOperationsSummary('user-1')).rejects.toMatchObject({status:403});
      expect(db.query).not.toHaveBeenCalled();
    } finally {
      if(previous===undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
      else process.env.MOMENTIA_MODERATOR_USER_IDS=previous;
    }
  });

  it('returns aggregate operations counts without exposing subscriber identities', async () => {
    const previous=process.env.MOMENTIA_MODERATOR_USER_IDS;
    process.env.MOMENTIA_MODERATOR_USER_IDS='moderator-1, moderator-2';
    db.query.mockResolvedValue({rows:[{
      subscription_count:'12',active_subscriptions:'8',trialing_subscriptions:'1',
      past_due_subscriptions:'2',ended_subscriptions:'1',webhook_pending:'3',
      webhook_processing:'1',webhook_dead_letter:'2',media_assets:'30',storage_bytes:'987654',
    }],rowCount:1} as never);
    try {
      await expect(service.getOperationsSummary('moderator-2')).resolves.toEqual({
        subscription_count:'12',active_subscriptions:'8',trialing_subscriptions:'1',
        past_due_subscriptions:'2',ended_subscriptions:'1',webhook_pending:'3',
        webhook_processing:'1',webhook_dead_letter:'2',media_assets:'30',storage_bytes:'987654',
      });
      expect(db.query).toHaveBeenCalledTimes(1);
      expect(db.query.mock.calls[0][0]).toContain('webhook_dead_letter');
      expect(db.query.mock.calls[0][0]).not.toContain('user_id,');
    } finally {
      if(previous===undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
      else process.env.MOMENTIA_MODERATOR_USER_IDS=previous;
    }
  });


  it('requires moderator authorization before listing dead-letter events', async () => {
    const previous = process.env.MOMENTIA_MODERATOR_USER_IDS;
    delete process.env.MOMENTIA_MODERATOR_USER_IDS;
    try {
      await expect(service.listOperationsDeadLetter('user-1')).rejects.toMatchObject({ status: 403 });
      expect(db.query).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
      else process.env.MOMENTIA_MODERATOR_USER_IDS = previous;
    }
  });

  it('lists dead-letter metadata without exposing event payloads', async () => {
    const previous = process.env.MOMENTIA_MODERATOR_USER_IDS;
    process.env.MOMENTIA_MODERATOR_USER_IDS = 'moderator-1';
    const items = [{ id: 'event-1', provider: 'provider-x', event_type: 'subscription.updated' }];
    db.query.mockResolvedValue({ rows: items, rowCount: 1 } as never);
    try {
      await expect(service.listOperationsDeadLetter('moderator-1', 25)).resolves.toEqual({ items });
      expect(db.query).toHaveBeenCalledWith(expect.stringContaining("processing_status='dead_letter'"), [25]);
      expect(db.query.mock.calls[0][0]).not.toContain('payload');
    } finally {
      if (previous === undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
      else process.env.MOMENTIA_MODERATOR_USER_IDS = previous;
    }
  });

  it('authorizes moderator retries and only resets dead-letter events', async () => {
    const previous = process.env.MOMENTIA_MODERATOR_USER_IDS;
    process.env.MOMENTIA_MODERATOR_USER_IDS = 'moderator-1';
    db.query.mockResolvedValue({
      rows: [{ id: '11111111-1111-4111-8111-111111111111', processing_status: 'received' }],
      rowCount: 1,
    } as never);
    try {
      await expect(service.retryOperationsDeadLetter('moderator-1', '11111111-1111-4111-8111-111111111111'))
        .resolves.toMatchObject({ retried: true, event: { processing_status: 'received' } });
      expect(db.query.mock.calls[0][0]).toContain("processing_status='dead_letter'");
    } finally {
      if (previous === undefined) delete process.env.MOMENTIA_MODERATOR_USER_IDS;
      else process.env.MOMENTIA_MODERATOR_USER_IDS = previous;
    }
  });

  it('rejects invalid dead-letter event ids before querying', async () => {
    process.env.MOMENTIA_MODERATOR_USER_IDS = 'moderator-1';
    await expect(service.retryOperationsDeadLetter('moderator-1', 'not-a-uuid')).rejects.toMatchObject({ status: 400 });
    expect(db.query).not.toHaveBeenCalled();
  });

});