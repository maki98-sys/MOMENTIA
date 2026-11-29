/** Build the constrained FFmpeg command used to extract a JPEG poster. */
export function buildVideoPosterArgs(sourcePath: string, targetPath: string): string[] {
  return [
    '-nostdin', '-y',
    '-protocol_whitelist', 'file,pipe',
    '-max_alloc', '67108864',
    '-ss', '1',
    '-i', sourcePath,
    '-frames:v', '1',
    // Escape the filter-graph comma once for FFmpeg's option parser.
    '-vf', 'scale=min(1280\\,iw):-2',
    '-q:v', '3',
    '-fs', '20971520',
    targetPath,
  ];
}
