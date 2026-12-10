# Original fighter loading

The lobby first loads the featured character. Character selection schedules the actual preview and solo/challenge roster ahead of background previews; friend rooms use the roster from their existing preparation ticket. If an original is already downloading, choosing that character does not restart it. A subsequent retry gets the new priority. Only one extra preview is warmed at a time, once required fighters are available.

The selector displays status per required original. A failed required model can be retried while another request is still pending. A retry bypasses the browser cache at the canonical URL, and a truncated or partial GLB is never considered ready. Streaming browsers display decoded progress from the GLB header instead of using the encoded HTTP length. Progress renews the network idle timer; unavailable streams use the bounded array-buffer path. Download and decode both have finite bounds.

The build precompresses the four original GLBs with Brotli. Clients that accept it receive the smaller response; gzip and raw responses remain available. Decoding every response against the original GLB returned identical bytes. The Duo and Office training roster transfers 961,314 bytes with Brotli versus 1,548,307 bytes with gzip; this is a byte reduction, not a connection-speed guarantee.

## Verification

- Local production serving real original GLBs, Chrome mobile viewport: open Single-player Practice, pick Office. Fulfil Office with a real truncated 206, close the second request, and pause any unrelated Girl fetch. On 1.9.4 the selector showed a global count and did not offer Retry; in the candidate it reports Office failed, offers Retry, and does not prefetch Girl while Office is needed. Repeated Retry clicks share one new request. Release it and start normally: Office has one original model and Duo has two; training and controls work before Girl loads.
- For the same normal route, send the actual 792,238-byte gzip Office model in 16 chunks spaced about 2.18 s. 1.9.4 aborted while receiving after 30.001 s and started a second request. The candidate received all 16 chunks in 32.811 s without a duplicate request, displayed advancing percentages, and entered training with the original fighters. The test concerns interrupted transfer, not wall-clock gains over a deliberately fast second response.
- `scripts/mobile-flow.test.mjs`: covers split GLB headers, decoded length with compressed transport, an active stream past 30 s, a true stall, fresh request after malformed data, repeated retry deduplication and stale results.
- `scripts/original-model-transport.test.mjs` and `scripts/model-delivery.test.mjs`: exercise the production server's content negotiation and byte-identical Brotli, gzip and raw model decoding.
- `scripts/verify-bundled-gameplay.cjs` and `scripts/verify-friend-original-models.cjs`: normal solo and friend-room flows, required versus unneeded rigs, stale roster tickets, network loss/AI replacement, cold reconnect to the same live round, and restored control without bypassing opened settings.
- No physical WeChat device was available.
