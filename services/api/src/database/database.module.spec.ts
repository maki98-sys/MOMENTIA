jest.mock('pg',()=>({
  Pool:jest.fn().mockImplementation((options)=>({options,on:jest.fn()})),
}));

import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { Pool } from 'pg';
import { DATABASE_POOL } from './database.constants';
import { DatabaseModule } from './database.module';

describe('DatabaseModule pool configuration',()=>{
  const factory=()=>{
    const providers=Reflect.getMetadata(MODULE_METADATA.PROVIDERS,DatabaseModule) as any[];
    return providers.find(provider=>provider.provide===DATABASE_POOL).useFactory;
  };

  beforeEach(()=>jest.clearAllMocks());

  it('creates a bounded PostgreSQL pool using configured values',()=>{
    const config={
      getOrThrow:jest.fn().mockReturnValue('postgres://momentia:test@localhost/db'),
      get:jest.fn((key:string,fallback:any)=>{
        const values:Record<string,unknown>={
          DATABASE_POOL_MAX:20,
          DATABASE_SSL:false,
          DATABASE_STATEMENT_TIMEOUT_MS:1000,
          DATABASE_QUERY_TIMEOUT_MS:240000,
          DATABASE_IDLE_TRANSACTION_TIMEOUT_MS:1000,
        };
        return key in values?values[key]:fallback;
      }),
    };
    const pool=factory()(config as any);
    expect(Pool).toHaveBeenCalledWith(expect.objectContaining({
      connectionString:'postgres://momentia:test@localhost/db',
      max:20,ssl:false,application_name:'momentia-api',
      connectionTimeoutMillis:5000,idleTimeoutMillis:30000,
      statement_timeout:1000,query_timeout:240000,
      options:'-c idle_in_transaction_session_timeout=1000',
    }));
    expect(pool.on).toHaveBeenCalledWith('error',expect.any(Function));
  });

  it('falls back for out-of-range pool limits and enables verified TLS',()=>{
    const config={
      getOrThrow:jest.fn().mockReturnValue('postgres://momentia:test@localhost/db'),
      get:jest.fn((key:string,fallback:any)=>{
        const values:Record<string,unknown>={
          DATABASE_POOL_MAX:100,
          DATABASE_SSL:true,
          DATABASE_STATEMENT_TIMEOUT_MS:500,
          DATABASE_QUERY_TIMEOUT_MS:999999,
          DATABASE_IDLE_TRANSACTION_TIMEOUT_MS:200000,
        };
        return key in values?values[key]:fallback;
      }),
    };
    const pool=factory()(config as any);
    expect(Pool).toHaveBeenCalledWith(expect.objectContaining({
      max:10,ssl:{rejectUnauthorized:true},
      statement_timeout:60000,query_timeout:65000,
      options:'-c idle_in_transaction_session_timeout=200000',
    }));
    const logger=jest.spyOn(Logger,'error').mockImplementation(()=>undefined);
    const errorHandler=pool.on.mock.calls[0][1];
    const error=new Error('idle client error');
    errorHandler(error);
    expect(logger).toHaveBeenCalledWith('Unexpected idle PostgreSQL client error',error.stack,'DatabasePool');
    logger.mockRestore();
  });
});
