import { DatabaseService } from './database.service';

const createMetrics = () => ({ recordDatabaseOperation: jest.fn() });

describe('DatabaseService',()=>{
  it('holds a session-level shared authorization lock until the returned lease is released',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[],rowCount:1});
    const release=jest.fn();
    const client={query,release};
    const pool={connect:jest.fn().mockResolvedValue(client),query:jest.fn(),end:jest.fn()};
    const db=new DatabaseService(pool as any,createMetrics() as any);
    const lease=await db.acquireAuthorizationReadLock();
    expect(query).toHaveBeenCalledWith("SELECT pg_advisory_lock_shared(hashtextextended('momentia.sync.authorization', 0))");
    expect(release).not.toHaveBeenCalled();
    await lease.release();
    expect(query).toHaveBeenLastCalledWith("SELECT pg_advisory_unlock_shared(hashtextextended('momentia.sync.authorization', 0))");
    expect(release).toHaveBeenCalledTimes(1);
    await lease.release();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('discards a connection when releasing a session-level authorization lock fails',async()=>{
    const failure=new Error('unlock failed');
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:1})
      .mockRejectedValueOnce(failure);
    const release=jest.fn();
    const client={query,release};
    const pool={connect:jest.fn().mockResolvedValue(client),query:jest.fn(),end:jest.fn()};
    const db=new DatabaseService(pool as any,createMetrics() as any);
    const lease=await db.acquireAuthorizationReadLock();
    await expect(lease.release()).rejects.toBe(failure);
    expect(release).toHaveBeenCalledWith(failure);
  });

  it('commits a successful transaction and returns its result',async()=>{
    const query=jest.fn().mockResolvedValue({rows:[],rowCount:0});
    const release=jest.fn();
    const client={query,release};
    const pool={connect:jest.fn().mockResolvedValue(client),query:jest.fn(),end:jest.fn()};
    const db=new DatabaseService(pool as any, createMetrics() as any);
    await expect(db.transaction(async()=>({id:'created'}))).resolves.toEqual({id:'created'});
    expect(query.mock.calls.map(call=>call[0])).toEqual(['BEGIN','COMMIT']);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith();
  });

  it('rolls back and preserves the original operation error',async()=>{
    const original=new Error('operation failed');
    const query=jest.fn().mockResolvedValue({rows:[],rowCount:0});
    const release=jest.fn();
    const client={query,release};
    const pool={connect:jest.fn().mockResolvedValue(client),query:jest.fn(),end:jest.fn()};
    const db=new DatabaseService(pool as any, createMetrics() as any);
    await expect(db.transaction(async()=>{throw original;})).rejects.toBe(original);
    expect(query.mock.calls.map(call=>call[0])).toEqual(['BEGIN','ROLLBACK']);
    expect(release).toHaveBeenCalledWith();
  });

  it('discards a client when rollback itself fails',async()=>{
    const original=new Error('operation failed');
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockRejectedValueOnce(new Error('connection lost'));
    const release=jest.fn();
    const client={query,release};
    const pool={connect:jest.fn().mockResolvedValue(client),query:jest.fn(),end:jest.fn()};
    const db=new DatabaseService(pool as any, createMetrics() as any);
    await expect(db.transaction(async()=>{throw original;})).rejects.toBe(original);
    expect(release).toHaveBeenCalledWith(expect.any(Error));
  });

  it('rolls back when commit fails and preserves the commit error',async()=>{
    const commitError=new Error('commit failed');
    const query=jest.fn()
      .mockResolvedValueOnce({rows:[],rowCount:0})
      .mockRejectedValueOnce(commitError)
      .mockResolvedValueOnce({rows:[],rowCount:0});
    const release=jest.fn();
    const pool={connect:jest.fn().mockResolvedValue({query,release}),query:jest.fn(),end:jest.fn()};
    const db=new DatabaseService(pool as any, createMetrics() as any);
    await expect(db.transaction(async()=>42)).rejects.toBe(commitError);
    expect(query.mock.calls.map(call=>call[0])).toEqual(['BEGIN','COMMIT','ROLLBACK']);
    expect(release).toHaveBeenCalledWith();
  });

  it('delegates parameterized queries and records bounded operation metrics',async()=>{
    const result={rows:[{id:'row-1'}],rowCount:1};
    const pool={connect:jest.fn(),query:jest.fn().mockResolvedValue(result),end:jest.fn()};
    const metrics=createMetrics();
    const db=new DatabaseService(pool as any, metrics as any);
    await expect(db.query('SELECT $1::text AS id',['row-1'])).resolves.toBe(result);
    expect(metrics.recordDatabaseOperation).toHaveBeenCalledWith('query','success',expect.any(Number));
    expect(pool.query).toHaveBeenCalledWith('SELECT $1::text AS id',['row-1']);
  });

  it('pings PostgreSQL with a lightweight query',async()=>{
    const pool={connect:jest.fn(),query:jest.fn().mockResolvedValue({rows:[{ '?column?':1 }]}),end:jest.fn()};
    const metrics=createMetrics();
    const db=new DatabaseService(pool as any, metrics as any);
    await expect(db.ping()).resolves.toBeUndefined();
    expect(metrics.recordDatabaseOperation).toHaveBeenCalledWith('ping','success',expect.any(Number));
    expect(pool.query).toHaveBeenCalledWith('SELECT 1');
  });

  it('closes the pool during application shutdown',async()=>{
    const pool={connect:jest.fn(),query:jest.fn(),end:jest.fn().mockResolvedValue(undefined)};
    const db=new DatabaseService(pool as any, createMetrics() as any);
    await expect(db.onApplicationShutdown()).resolves.toBeUndefined();
    expect(pool.end).toHaveBeenCalledTimes(1);
  });

  it('propagates a connection acquisition failure without attempting a release',async()=>{
    const failure=new Error('pool unavailable');
    const pool={connect:jest.fn().mockRejectedValue(failure),query:jest.fn(),end:jest.fn()};
    const db=new DatabaseService(pool as any, createMetrics() as any);
    await expect(db.transaction(async()=>42)).rejects.toBe(failure);
  });
});
