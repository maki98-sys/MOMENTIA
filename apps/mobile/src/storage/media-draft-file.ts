export async function persistMediaDraftFile<T>(
  copyFile: () => Promise<void>,
  persistRecord: () => Promise<T>,
  removeFile: () => Promise<void>,
): Promise<T> {
  try {
    await copyFile();
    return await persistRecord();
  } catch (error) {
    await removeFile().catch(() => undefined);
    throw error;
  }
}
