import {
  copyFile,
  fileSize,
  appendText,
  truncateFile,
  restrictFile,
} from '@once-upon-a-diff/adapters/stores/fs/files';

/** How big bridge.log may grow before its lines move to bridge.log.1: with that backup the log is at most twice this. */
const BRIDGE_LOG_MAX_BYTES = 5 * 1024 * 1024;

/** Copy and truncate, never rename: the bridge's stderr (deploy-local.sh, launchd) holds the descriptor, which follows the inode. */
export function makeBridgeLog(
  file: string,
  maxBytes = BRIDGE_LOG_MAX_BYTES,
): (text: string) => void {
  return (text) => {
    try {
      if (fileSize(file) + text.length > maxBytes) {
        copyFile(file, `${file}.1`);
        restrictFile(`${file}.1`, 0o600);
        truncateFile(file);
      }
      appendText(file, text, 0o600);
    } catch {
      /* the log is a convenience */
    }
  };
}
