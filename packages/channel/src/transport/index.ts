// Re-export-only barrel for the transport concern: the pluggable wire seams a channel dials
// through — `sse` over an HTTP stream, `ws` over a WebSocket — plus the url source they share.
// No logic here.
export { createSseTransport, type SseTransportOptions } from "./sse"
export type { UrlSource } from "./url"
export {
  createWsTransport,
  type WebSocketConnectInit,
  type WebSocketFactory,
  type WebSocketLike,
  type WsFrameDecoder,
  type WsHeartbeat,
  type WsTransportOptions,
} from "./ws"
