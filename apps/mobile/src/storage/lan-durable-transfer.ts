import type { LanAuthorizationScope } from './lan-authenticated-connection';
import type { LanSecureFrame } from './lan-secure-channel';
import {
  createLanTransferInboxReceiver,
  persistLanReceivedBundle,
  type LanBundlePersistResult,
} from './lan-bundle-inbox';
import {
  sendLanScopedBundle,
  type LanTransferReceiver,
  type LanTransferResult,
} from './lan-transfer';
import {
  encodeLanTransferReceipt,
  validateLanTransferReceipt,
} from './lan-transfer-receipt';
import {
  decodeLanResumeControlMessage,
  encodeLanResumeControlMessage,
  type LanResumeRequest,
  type LanResumeStateMessage,
} from './lan-resume-control';
import type { LanTcpSecureConnection } from './lan-tcp-transport';
import {
  assembleLanResumableTransfer,
  beginLanResumableTransfer,
  getLanResumableTransferState,
  markLanResumableTransferStaged,
  persistLanResumableChunk,
  readLanResumableChunks,
} from './lan-transfer-resume';

type Database = import('expo-sqlite').SQLiteDatabase;
type ReceiptResult = LanTransferResult & { receipt: 'STORED' | 'DUPLICATE' };

async function databaseFrom(provider?: () => Promise<Database>): Promise<Database> {
  return provider ? provider() : (await import('./database')).getLocalDatabase();
}

function sameScope(left: LanAuthorizationScope, right: LanAuthorizationScope): boolean {
  return left.type === right.type && left.id === right.id;
}

export type LanDurableTransferEndpoint = {
  /** Resolves only after the remote inbox has committed and its receipt is validated. */
  sendBundle(value: unknown, createTransferId?: () => Promise<string>): Promise<ReceiptResult>;
  /** Retransmits only chunks the receiving device reports as missing after a reconnect. */
  resumeBundle(transferId: string): Promise<ReceiptResult>;
  /** Route every authenticated frame from the connection through this method. */
  receive(frame: LanSecureFrame): Promise<void>;
  close(): void;
};

export function createLanDurableTransferEndpoint(options: {
  connection: LanTcpSecureConnection;
  scope: LanAuthorizationScope;
  getDatabase?: () => Promise<Database>;
  timeoutMs?: number;
  onError?(error: Error): void;
}): LanDurableTransferEndpoint {
  const timeoutMs = options.timeoutMs ?? 15_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
    throw new Error('El tiempo límite del recibo LAN no es válido.');
  }

  let closed = false;
  let pending: {
    expected: LanTransferResult;
    resolve(value: ReceiptResult): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  let resumeStateWaiter: {
    transferId: string;
    resolve(value: LanResumeStateMessage): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  let receiver: LanTransferReceiver;
  const createReceiver = (): LanTransferReceiver => createLanTransferInboxReceiver({
    scope: options.scope,
    getDatabase: options.getDatabase,
    onError: options.onError,
    async onStored(result: LanBundlePersistResult) {
      const transfer = { transferId: result.transferId, byteLength: result.byteLength, sha256: result.sha256 };
      receiver = createReceiver();
      options.connection.send('control', encodeLanTransferReceipt(transfer, result.scope, result.state));
    },
  });
  receiver = createReceiver();

  const rejectPending = (error: Error) => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.reject(error);
    pending = null;
  };

  const setPendingReceipt = (expected: LanTransferResult): Promise<ReceiptResult> => {
    if (pending) throw new Error('Ya existe una transferencia LAN esperando confirmación.');
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        rejectPending(new Error('No se recibió confirmación de persistencia LAN dentro del tiempo límite.'));
      }, timeoutMs);
      pending = { expected, resolve, reject, timer };
    });
  };

  const receiveResumeControl = async (frame: LanSecureFrame): Promise<boolean> => {
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.payload));
    } catch {
      throw new Error('El mensaje de control LAN no contiene JSON UTF-8 válido.');
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || (raw as Record<string, unknown>).protocol !== 'MOMENTIA-LAN-RESUME') return false;

    const message = decodeLanResumeControlMessage(frame.payload);
    if (!sameScope(message.scope, options.scope)) {
      throw new Error('La reanudación LAN no corresponde al alcance autenticado.');
    }

    if (message.kind === 'resume-state') {
      if (!resumeStateWaiter || resumeStateWaiter.transferId !== message.transferId) {
        throw new Error('Se recibió un estado de reanudación LAN sin una solicitud pendiente.');
      }
      const waiter = resumeStateWaiter;
      clearTimeout(waiter.timer);
      resumeStateWaiter = null;
      waiter.resolve(message);
      return true;
    }

    if (message.kind === 'resume-request') {
      const db = await databaseFrom(options.getDatabase);
      const manifest = message as LanResumeRequest;
      const state = await beginLanResumableTransfer(db, {
        transferId: manifest.transferId,
        scope: manifest.scope,
        byteLength: manifest.byteLength,
        chunkCount: manifest.chunkCount,
        sha256: manifest.sha256,
      });
      options.connection.send('control', encodeLanResumeControlMessage({
        protocol: 'MOMENTIA-LAN-RESUME', version: 1, kind: 'resume-state',
        transferId: manifest.transferId, scope: manifest.scope,
        chunkCount: state.session.chunkCount,
        receivedIndexes: state.receivedIndexes,
        missingIndexes: state.missingIndexes,
      }));
      return true;
    }

    if (message.kind === 'resume-chunk') {
      const db = await databaseFrom(options.getDatabase);
      await persistLanResumableChunk(db, message.transferId, message.scope, message.index, message.data);
      return true;
    }

    if (message.kind === 'resume-complete') {
      const db = await databaseFrom(options.getDatabase);
      const state = await getLanResumableTransferState(db, message.transferId, message.scope);
      if (state.session.byteLength !== message.byteLength || state.session.sha256 !== message.sha256) {
        throw new Error('La finalización LAN no coincide con el manifiesto persistido.');
      }
      const assembled = await assembleLanResumableTransfer(db, message.transferId, message.scope);
      const stored = await persistLanReceivedBundle(db, options.scope, assembled.value, assembled.result);
      await markLanResumableTransferStaged(db, message.transferId, message.scope);
      options.connection.send('control', encodeLanTransferReceipt(
        { transferId: stored.transferId, byteLength: stored.byteLength, sha256: stored.sha256 },
        stored.scope,
        stored.state,
      ));
      return true;
    }

    return false;
  };

  return {
    async sendBundle(value, createTransferId) {
      if (closed) throw new Error('El endpoint LAN está cerrado.');
      if (pending) throw new Error('Ya existe una transferencia LAN esperando confirmación.');
      let receiptPromise: Promise<ReceiptResult> | null = null;
      try {
        await sendLanScopedBundle(
          options.connection,
          options.scope,
          value,
          createTransferId,
          expected => { receiptPromise = setPendingReceipt(expected); },
          async (manifest, chunks) => {
            const db = await databaseFrom(options.getDatabase);
            await beginLanResumableTransfer(db, manifest);
            for (const chunk of chunks) {
              await persistLanResumableChunk(db, manifest.transferId, manifest.scope, chunk.index, chunk.data);
            }
          },
        );
        if (!receiptPromise) throw new Error('No se pudo iniciar la confirmación durable LAN.');
        return await receiptPromise;
      } catch (error) {
        rejectPending(error instanceof Error ? error : new Error('Falló el envío LAN.'));
        throw error;
      }
    },

    async resumeBundle(transferId) {
      if (closed) throw new Error('El endpoint LAN está cerrado.');
      if (pending || resumeStateWaiter) throw new Error('Ya existe una operación LAN esperando respuesta.');
      const db = await databaseFrom(options.getDatabase);
      const local = await getLanResumableTransferState(db, transferId, options.scope);
      if (local.receivedIndexes.length !== local.session.chunkCount) {
        throw new Error('El emisor no conserva todos los fragmentos necesarios para reanudar.');
      }

      const statePromise = new Promise<LanResumeStateMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (!resumeStateWaiter) return;
          resumeStateWaiter = null;
          reject(new Error('No se recibió el estado de reanudación LAN dentro del tiempo límite.'));
        }, timeoutMs);
        resumeStateWaiter = { transferId, resolve, reject, timer };
      });

      try {
        options.connection.send('control', encodeLanResumeControlMessage({
          protocol: 'MOMENTIA-LAN-RESUME', version: 1, kind: 'resume-request',
          transferId, scope: options.scope, byteLength: local.session.byteLength,
          chunkCount: local.session.chunkCount, sha256: local.session.sha256,
        }));
        const remote = await statePromise;
        if (remote.chunkCount !== local.session.chunkCount) {
          throw new Error('El receptor LAN devolvió un mapa de fragmentos incompatible.');
        }
        const expected = {
          transferId, byteLength: local.session.byteLength, sha256: local.session.sha256,
        };
        const receiptPromise = setPendingReceipt(expected);
        const missing = await readLanResumableChunks(db, transferId, options.scope, remote.missingIndexes);
        for (const chunk of missing) {
          options.connection.send('control', encodeLanResumeControlMessage({
            protocol: 'MOMENTIA-LAN-RESUME', version: 1, kind: 'resume-chunk',
            transferId, scope: options.scope, index: chunk.index, data: chunk.data,
          }));
        }
        options.connection.send('control', encodeLanResumeControlMessage({
          protocol: 'MOMENTIA-LAN-RESUME', version: 1, kind: 'resume-complete',
          transferId, scope: options.scope, byteLength: expected.byteLength, sha256: expected.sha256,
        }));
        return await receiptPromise;
      } catch (error) {
        const activeWaiter = resumeStateWaiter as {
          transferId: string;
          resolve(value: LanResumeStateMessage): void;
          reject(error: Error): void;
          timer: ReturnType<typeof setTimeout>;
        } | null;
        if (activeWaiter?.transferId === transferId) {
          clearTimeout(activeWaiter.timer);
          resumeStateWaiter = null;
        }
        rejectPending(error instanceof Error ? error : new Error('Falló la reanudación LAN.'));
        throw error;
      }
    },

    async receive(frame) {
      if (closed) throw new Error('El endpoint LAN está cerrado.');
      try {
        if (frame.type === 'control') {
          if (await receiveResumeControl(frame)) return;
          if (!pending) throw new Error('Se recibió un recibo LAN sin una transferencia pendiente.');
          const receipt = validateLanTransferReceipt(frame.payload, pending.expected, options.scope);
          const current = pending;
          clearTimeout(current.timer);
          pending = null;
          current.resolve({ ...current.expected, receipt: receipt.state });
          return;
        }
        await receiver.receive(frame);
      } catch (error) {
        const normalized = error instanceof Error ? error : new Error('Falló la transferencia LAN.');
        rejectPending(normalized);
        if (resumeStateWaiter) {
          clearTimeout(resumeStateWaiter.timer);
          resumeStateWaiter.reject(normalized);
          resumeStateWaiter = null;
        }
        options.onError?.(normalized);
        throw normalized;
      }
    },

    close() {
      if (closed) return;
      closed = true;
      receiver.close();
      rejectPending(new Error('La conexión LAN se cerró antes de confirmar la persistencia.'));
      if (resumeStateWaiter) {
        clearTimeout(resumeStateWaiter.timer);
        resumeStateWaiter.reject(new Error('La conexión LAN se cerró antes de recibir el estado de reanudación.'));
        resumeStateWaiter = null;
      }
    },
  };
}
