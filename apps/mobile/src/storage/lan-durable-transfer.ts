import type { LanAuthorizationScope } from './lan-authenticated-connection';
import type { LanSecureFrame } from './lan-secure-channel';
import {
  createLanTransferInboxReceiver,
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
import type { LanTcpSecureConnection } from './lan-tcp-transport';
import { beginLanResumableTransfer, persistLanResumableChunk } from './lan-transfer-resume';

export type LanDurableTransferEndpoint = {
  /** Resolves only after the remote inbox has committed and its receipt is validated. */
  sendBundle(
    value: unknown,
    createTransferId?: () => Promise<string>,
  ): Promise<LanTransferResult & { receipt: 'STORED' | 'DUPLICATE' }>;
  /** Route every authenticated frame from the connection through this method. */
  receive(frame: LanSecureFrame): Promise<void>;
  close(): void;
};

export function createLanDurableTransferEndpoint(options: {
  connection: LanTcpSecureConnection;
  scope: LanAuthorizationScope;
  getDatabase?: () => Promise<import('expo-sqlite').SQLiteDatabase>;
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
    resolve(value: LanTransferResult & { receipt: 'STORED' | 'DUPLICATE' }): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

  let receiver: LanTransferReceiver;
  const createReceiver = (): LanTransferReceiver => createLanTransferInboxReceiver({
    scope: options.scope,
    getDatabase: options.getDatabase,
    onError: options.onError,
    async onStored(result: LanBundlePersistResult) {
      // The inbox receiver closes its one-transfer parser after completion.
      // Replace it only after durable persistence, then acknowledge the sender.
      const transfer = {
        transferId: result.transferId,
        byteLength: result.byteLength,
        sha256: result.sha256,
      };
      receiver = createReceiver();
      options.connection.send(
        'control',
        encodeLanTransferReceipt(transfer, result.scope, result.state),
      );
    },
  });
  receiver = createReceiver();

  const rejectPending = (error: Error) => {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.reject(error);
    pending = null;
  };

  return {
    async sendBundle(value, createTransferId) {
      if (closed) throw new Error('El endpoint LAN está cerrado.');
      if (pending) throw new Error('Ya existe una transferencia LAN esperando confirmación.');
      let resolveReceipt!: (value: LanTransferResult & { receipt: 'STORED' | 'DUPLICATE' }) => void;
      let rejectReceipt!: (error: Error) => void;
      const receiptPromise = new Promise<LanTransferResult & { receipt: 'STORED' | 'DUPLICATE' }>((resolve, reject) => {
        resolveReceipt = resolve;
        rejectReceipt = reject;
      });

      try {
        await sendLanScopedBundle(
          options.connection,
          options.scope,
          value,
          createTransferId,
          expected => {
            const timer = setTimeout(() => {
              rejectPending(new Error('No se recibió confirmación de persistencia LAN dentro del tiempo límite.'));
            }, timeoutMs);
            pending = {
              expected,
              resolve: resolveReceipt,
              reject: rejectReceipt,
              timer,
            };
          },
          async (manifest, chunks) => {
            const db = options.getDatabase
              ? await options.getDatabase()
              : await (await import('./database')).getLocalDatabase();
            await beginLanResumableTransfer(db, manifest);
            for (const chunk of chunks) {
              await persistLanResumableChunk(db, manifest.transferId, manifest.scope, chunk.index, chunk.data);
            }
          },
        );
        return await receiptPromise;
      } catch (error) {
        rejectPending(error instanceof Error ? error : new Error('Falló el envío LAN.'));
        throw error;
      }
    },

    async receive(frame) {
      if (closed) throw new Error('El endpoint LAN está cerrado.');
      try {
        if (frame.type === 'control') {
          let value: unknown;
          try {
            value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(frame.payload));
          } catch {
            throw new Error('El recibo LAN no contiene JSON válido.');
          }
          if (!value || typeof value !== 'object' || Array.isArray(value)
            || typeof (value as Record<string, unknown>).transferId !== 'string') {
            throw new Error('El recibo LAN tiene un formato inválido.');
          }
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
        options.onError?.(normalized);
        throw normalized;
      }
    },

    close() {
      if (closed) return;
      closed = true;
      receiver.close();
      rejectPending(new Error('La conexión LAN se cerró antes de confirmar la persistencia.'));
    },
  };
}
