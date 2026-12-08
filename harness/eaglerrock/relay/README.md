# EaglerRock network relay

This standalone Node.js service provides EaglerRock's browser networking
bridges. The current guest ABI still uses the historical `/__cronus/*`
endpoint names; these are compatibility-level wire identifiers, not product
branding. Keep them until the EaglerRock-generated guest glue and relay are
migrated together.

## WebSocket transports

- `/__cronus/ws`: first frame is UTF-8 JSON `{"url":"wss://...","headers":{...}}`; later text/binary frames are forwarded to the validated upstream WebSocket.
- `/__cronus/udp?host=server.example&port=19132`: destination metadata is supplied in the WebSocket URL, then each WebSocket message is a raw binary datagram. The relay resolves and pins a public IPv4 address and forwards RakNet datagrams without modifying their bytes.

The UDP bridge currently accepts public IPv4 destinations on UDP port 19132,
rejects private/reserved addresses, limits datagrams to 1492 bytes, bounds the
setup queue, and applies per-session packet/byte rate limits.

## HTTP and DNS

- `POST /__cronus/http` proxies the guest's HTTP ABI.
- `GET /__cronus/dns` returns filtered IPv4 DNS answers.
- `GET /healthz` returns `ok`.

## Configuration

Use `EAGLERROCK_CORS_ORIGINS`, `EAGLERROCK_WS_ALLOWED_HOSTS`, and
`EAGLERROCK_HTTP_ALLOWED_HOSTS`. The relay also accepts the older
`CRONUS_*` variables as fallbacks during migration. Origins default to
`https://eaglerrock.vercel.app`.

From this directory:

```sh
npm install
npm test
npm start
```
