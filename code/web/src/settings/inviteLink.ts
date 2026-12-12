import { publicAppOrigin } from '../config/publicOrigin';

/**
 * Shareable URL of an invite token, on the public web address (also when it is created in the
 * phone app, whose own origin opens nothing elsewhere). The token sits in the URL fragment, which
 * browsers never send to servers or proxies, so it stays out of access logs (`/invite#<token>`).
 */
export function inviteLink(token: string): string {
  return `${publicAppOrigin()}/invite#${token}`;
}
