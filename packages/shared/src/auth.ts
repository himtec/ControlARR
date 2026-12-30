/** GET /api/auth/status. Answers without a session, so it holds nothing private. */
export interface AuthStatus {
  /** The password login is switched on. */
  enabled: boolean;
  /** A password exists. When false, one has to be set on the server first. */
  passwordSet: boolean;
  loggedIn: boolean;
  /** The login is forced on or off by CONTROLARR_AUTH and cannot be changed in Settings. */
  fixed: boolean;
  /** Android app only: lets <img> tags load pictures (and nothing else). */
  imageToken?: string;
}

export interface SessionInfo {
  id: string;
  kind: 'browser' | 'app';
  label: string;
  created: number;
  lastSeen: number;
  current: boolean;
}

/** GET /api/containers/settings. */
export interface ContainerControl {
  /** The switch in Settings. */
  enabled: boolean;
  /** False while the login is off or has no password: container control then stays off. */
  loginOk: boolean;
  /** A helper process is running on this machine (Docker install with the Docker socket mounted). */
  localAvailable: boolean;
  helpers: Array<{ id: string; name: string; address: string; local: boolean }>;
}
