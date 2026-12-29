import assert from "node:assert/strict";
import test from "node:test";

import {
  isVoiceGatewayCapabilities,
  MAX_NDJSON_FRAME_BYTES,
  MAX_VOICE_INPUT_DEVICES,
  createBoundedUtf8NdjsonDecoder,
  encodeVoiceGatewayMessage,
  parseVoiceGatewayRequest,
  parseVoiceGatewayResponse,
} from "./index.js";
import { isVoiceGatewayRequestV2, isVoiceGatewayEventV2 } from "./v2.js";

const decoder = () => createBoundedUtf8NdjsonDecoder({ maxRecordBytes: MAX_NDJSON_FRAME_BYTES, maxBufferedBytes: MAX_NDJSON_FRAME_BYTES });

test("bounded fatal UTF-8 NDJSON decoder accepts fragmented multibyte and coalesced records", () => {
  const framer = decoder();
  const frame = new TextEncoder().encode('{"type":"health","requestId":"health_01","text":"农场"}\n');
  const split = frame.indexOf(0xe5) + 1;
  assert.deepEqual(framer.push(frame.subarray(0, split)), []);
  assert.deepEqual(framer.push(frame.subarray(split)), ['{"type":"health","requestId":"health_01","text":"农场"}']);
  assert.deepEqual(framer.push(new TextEncoder().encode('{"a":1}\n{"b":2}\n')), ['{"a":1}', '{"b":2}']);
  framer.finish();
});

test("NDJSON decoder rejects malformed UTF-8, CRLF, empty, oversize and incomplete frames then resets", () => {
  for (const bytes of [new Uint8Array([0xc3, 0x28, 0x0a]), new TextEncoder().encode("\r\n"), new Uint8Array([0x0a]), new Uint8Array(MAX_NDJSON_FRAME_BYTES)]) {
    const framer = decoder();
    assert.throws(() => framer.push(bytes));
    assert.deepEqual(framer.push(new TextEncoder().encode("{}\n")), ["{}"]);
  }
  const trailing = decoder();
  trailing.push(new TextEncoder().encode("{}"));
  assert.throws(() => trailing.finish(), /incomplete_trailing_data/);
  assert.deepEqual(trailing.push(new TextEncoder().encode("{}\n")), ["{}"]);
});

test("outbound encoding accepts only valid request or response variants", () => {
  assert.equal(
    encodeVoiceGatewayMessage({ type: "accepted", requestId: "request_01", value: true }),
    '{"type":"accepted","requestId":"request_01","value":true}\n',
  );
  assert.throws(
    () => encodeVoiceGatewayMessage({ type: "accepted", requestId: "request_01", extra: true } as never),
    /invalid_voice_gateway_message/,
  );
});

test("strict wire validators reject unknown keys and validate every variant", () => {
  assert.notEqual(parseVoiceGatewayRequest('{"type":"events","requestId":"events_01","sessionId":"session_01"}'), null);
  assert.equal(parseVoiceGatewayRequest('{"type":"events","requestId":"events_01","sessionId":"session_01","extra":true}'), null);
  assert.notEqual(parseVoiceGatewayResponse('{"type":"accepted","requestId":"request_01","value":true}'), null);
  assert.equal(parseVoiceGatewayResponse('{"type":"accepted","requestId":"request_01","value":true,"reasonCode":"ignored"}'), null);
  assert.notEqual(parseVoiceGatewayResponse('{"type":"error","requestId":null,"reasonCode":"bad_request"}'), null);
  assert.notEqual(parseVoiceGatewayResponse('{"type":"events","requestId":"request_01","events":[{"type":"partial_transcript","sessionId":"session_01","inputId":"input_01","text":"ok"}],"next":1}'), null);
  assert.equal(parseVoiceGatewayResponse('{"type":"events","requestId":"request_01","events":[{"type":"partial_transcript","sessionId":"session_01","inputId":"input_01","text":"ok","extra":true}],"next":1}'), null);
});

test("output device enumeration request/response round-trips with strict endpoint shape", () => {
  // Request: only { type, requestId }.
  assert.notEqual(parseVoiceGatewayRequest('{"type":"list_output_devices","requestId":"devices_01"}'), null);
  assert.equal(parseVoiceGatewayRequest('{"type":"list_output_devices","requestId":"devices_01","extra":true}'), null);
  // Response: devices must be { id: waveout:N, name: bounded }.
  assert.notEqual(
    parseVoiceGatewayResponse('{"type":"output_devices","requestId":"devices_01","devices":[{"id":"waveout:0","name":"Speakers"}]}'),
    null,
  );
  assert.notEqual(parseVoiceGatewayResponse('{"type":"output_devices","requestId":"devices_01","devices":[]}'), null);
  // Reject non-endpoint ids, missing names and out-of-bound names.
  assert.equal(
    parseVoiceGatewayResponse('{"type":"output_devices","requestId":"devices_01","devices":[{"id":"C:\\speakers","name":"X"}]}'),
    null,
  );
  assert.equal(
    parseVoiceGatewayResponse('{"type":"output_devices","requestId":"devices_01","devices":[{"id":"waveout:0"}]}'),
    null,
  );
  assert.equal(
    parseVoiceGatewayResponse(`{"type":"output_devices","requestId":"devices_01","devices":[{"id":"waveout:0","name":"${'x'.repeat(129)}"}]}`),
    null,
  );
});

test("input device enumeration request/response round-trips with strict endpoint and loopback shape", () => {
  assert.notEqual(parseVoiceGatewayRequest('{"type":"list_input_devices","requestId":"input_devices_01"}'), null);
  assert.equal(parseVoiceGatewayRequest('{"type":"list_input_devices","requestId":"input_devices_01","extra":true}'), null);
  assert.equal(parseVoiceGatewayRequest('{"type":"list_input_devices","requestId":"bad space"}'), null);
  const response = {
    type: "input_devices",
    requestId: "input_devices_01",
    devices: [
      { id: "wavein:0", name: "Microphone", isLoopback: false },
      { id: "wasapi:{0.0.0.00000000}.{abc_DEF-123}", name: "Stereo Mix", isLoopback: true },
    ],
  } as const;
  assert.notEqual(parseVoiceGatewayResponse(JSON.stringify(response)), null);
  assert.notEqual(parseVoiceGatewayResponse('{"type":"input_devices","requestId":"input_devices_01","devices":[]}'), null);
  assert.notEqual(parseVoiceGatewayResponse(JSON.stringify({ ...response, devices: [{ id: "wasapi:x", name: "Mic" }] })), null);
  assert.notEqual(
    parseVoiceGatewayResponse(
      JSON.stringify({
        ...response,
        devices: [
          {
            id: "wasapi:{0.0.0.00000000}.{abc_DEF-123}",
            name: "USB Mic",
            isLoopback: false,
            endpointId: "{0.0.0.00000000}.{abc_DEF-123}",
          },
        ],
      }),
    ),
    null,
  );
  assert.equal(encodeVoiceGatewayMessage(response), `${JSON.stringify(response)}\n`);
  for (const invalid of [
    { id: "C:\\mic", name: "Mic" },
    { id: "wavein:default", name: "Mic" },
    { id: "wavein:10000", name: "Mic" },
    { id: "waveout:0", name: "Mic" },
    { id: "wasapi:with space", name: "Mic" },
    { id: "wasapi:", name: "Mic" },
    { id: "wavein:0" },
    { id: "wavein:0", name: "" },
    { id: "wavein:0", name: "x".repeat(129) },
    { id: "wavein:0", name: "Mic", isLoopback: "yes" },
    { id: "wavein:0", name: "Mic", endpointId: "" },
    { id: "wavein:0", name: "Mic", endpointId: "has space" },
    { id: "wavein:0", name: "Mic", extra: true },
  ]) {
    assert.equal(
      parseVoiceGatewayResponse(JSON.stringify({ type: "input_devices", requestId: "input_devices_01", devices: [invalid] })),
      null,
      JSON.stringify(invalid),
    );
  }
  assert.equal(
    parseVoiceGatewayResponse(
      JSON.stringify({
        type: "input_devices",
        requestId: "input_devices_01",
        devices: Array.from({ length: MAX_VOICE_INPUT_DEVICES + 1 }, (_, index) => ({ id: `wavein:${index}`, name: `Mic ${index}` })),
      }),
    ),
    null,
  );
});

test("capabilities accept optional captureReady and speechReady booleans", () => {
  const base = { providerId: "fake-tts", modelRevision: "fake-v1", perUtteranceDirection: false, ready: false, epoch: 0 };
  assert.equal(isVoiceGatewayCapabilities(base), true);
  assert.equal(isVoiceGatewayCapabilities({ ...base, captureReady: true }), true);
  assert.equal(isVoiceGatewayCapabilities({ ...base, speechReady: false }), true);
  assert.equal(isVoiceGatewayCapabilities({ ...base, captureReady: true, speechReady: true }), true);
  assert.equal(isVoiceGatewayCapabilities({ ...base, captureReady: "yes" }), false);
  assert.equal(isVoiceGatewayCapabilities({ ...base, speechReady: 1 }), false);
  assert.equal(isVoiceGatewayCapabilities({ ...base, captureReady: true, extra: true }), false);
  const health = {
    type: "health",
    requestId: "health_01",
    status: "unavailable",
    protocolVersion: 1,
    capabilities: { ...base, captureReady: true, speechReady: false },
  };
  assert.notEqual(parseVoiceGatewayResponse(JSON.stringify(health)), null);
  assert.equal(
    parseVoiceGatewayResponse(JSON.stringify({ ...health, capabilities: { ...base, speechReady: "no" } })),
    null,
  );
});

test("v1 input device frames remain isolated from frozen v2 validators", () => {
  const request = parseVoiceGatewayRequest('{"type":"list_input_devices","requestId":"devices_01"}');
  assert.notEqual(request, null);
  assert.equal(isVoiceGatewayRequestV2(request), false);
  const response = parseVoiceGatewayResponse(
    '{"type":"input_devices","requestId":"devices_01","devices":[{"id":"wavein:0","name":"Mic"}]}',
  );
  assert.notEqual(response, null);
  assert.equal(isVoiceGatewayEventV2(response), false);
});
