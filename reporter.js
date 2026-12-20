const encoder = new TextEncoder();
const decoder = new TextDecoder();
const BROKER = 'wss://mqtt.pskreporter.info:1886/mqtt';
const RECEIVER_PREFIX = 'pskr/rxinfo/';

function packet(header, body = new Uint8Array()) {
  let length = body.length;
  const size = [];
  do {
    const digit = length % 128;
    length = Math.floor(length / 128);
    size.push(digit + (length > 0 ? 128 : 0));
  } while (length > 0);
  return new Uint8Array([header, ...size, ...body]);
}

function mqttString(value) {
  const bytes = encoder.encode(value);
  return [bytes.length >> 8, bytes.length & 255, ...bytes];
}

export function reportTopics(grid) {
  const prefix = 'pskr/filter/v2/+/+/+/+/';
  return [prefix + grid + '/#', prefix + '+/' + grid + '/#'];
}

export function watchReports(grid, onReport, onStatus, onReceiverInfo, Socket = WebSocket) {
  if (!/^[A-R]{2}\d{2}$/.test(grid)) throw new Error('A four-character grid is required');
  const topics = reportTopics(grid);
  let stopped = false;
  let reconnect;
  let socket;
  let failures = 0;
  let wanted = new Set();
  let updateReceivers;

  function open() {
    if (stopped) return;
    onStatus('Connecting');
    const connection = socket = new Socket(BROKER, 'mqtt');
    connection.binaryType = 'arraybuffer';
    let buffer = new Uint8Array();
    let heartbeat;
    let lastInbound = Date.now();
    let packetId = 1;
    const subscribed = new Set();
    const handshake = setTimeout(() => connection.close(), 12_000);

    function syncReceivers() {
      if (connection.readyState !== 1) return;
      const removals = [...subscribed].filter((topic) => !wanted.has(topic));
      const additions = [...wanted].filter((topic) => !subscribed.has(topic));
      for (const [changes, subscribe] of [[removals, false], [additions, true]]) {
        if (!changes.length) continue;
        packetId = packetId === 65535 ? 2 : packetId + 1;
        const payload = changes.flatMap((topic) => subscribe ? [...mqttString(topic), 0] : mqttString(topic));
        connection.send(packet(subscribe ? 0x82 : 0xa2, [packetId >> 8, packetId & 255, ...payload]));
      }
      subscribed.clear();
      for (const topic of wanted) subscribed.add(topic);
    }

    connection.onopen = () => {
      const id = 'pota-picks-' + crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
      connection.send(packet(0x10, [...mqttString('MQTT'), 4, 2, 0, 60, ...mqttString(id)]));
    };

    function handle(header, body) {
      const type = header >> 4;
      if (type === 2) {
        if (body.length !== 2 || body[1] !== 0) {
          connection.close();
          return;
        }
        connection.send(packet(0x82, [0, 1, ...topics.flatMap((topic) => [...mqttString(topic), 0])]));
      } else if (type === 9 && !updateReceivers) {
        if (body.length !== 2 + topics.length || body[0] !== 0 || body[1] !== 1 || body.slice(2).some((code) => code !== 0)) {
          connection.close();
          return;
        }
        clearTimeout(handshake);
        failures = 0;
        updateReceivers = syncReceivers;
        onStatus('Connected');
        syncReceivers();
        heartbeat = setInterval(() => {
          if (Date.now() - lastInbound > 90_000) connection.close();
          else if (connection.readyState === 1) connection.send(packet(0xc0));
        }, 30_000);
      } else if (type === 3 && body.length > 2 && (header & 6) === 0) {
        const start = 2 + body[0] * 256 + body[1];
        if (start > body.length || start <= 2) return;
        const topic = decoder.decode(body.subarray(2, start));
        const receiver = topic.startsWith(RECEIVER_PREFIX);
        if (receiver && !subscribed.has(topic)) return;
        if (!receiver && (!topic.startsWith('pskr/filter/v2/') || start === body.length)) return;
        let raw;
        try { raw = start === body.length ? null : JSON.parse(decoder.decode(body.subarray(start))); } catch { return; }
        if (receiver) onReceiverInfo(topic.slice(RECEIVER_PREFIX.length).replaceAll('.', '/'), raw);
        else onReport(raw);
      }
    }

    connection.onmessage = ({ data }) => {
      if (stopped || !(data instanceof ArrayBuffer)) return;
      lastInbound = Date.now();
      const incoming = new Uint8Array(data);
      const joined = new Uint8Array(buffer.length + incoming.length);
      joined.set(buffer);
      joined.set(incoming, buffer.length);
      buffer = joined;
      let offset = 0;
      while (buffer.length - offset >= 2) {
        let size = 0;
        let cursor = offset + 1;
        let shift = 0;
        while (cursor < buffer.length) {
          const digit = buffer[cursor++];
          size += (digit & 127) * 2 ** shift;
          shift += 7;
          if (!(digit & 128)) break;
          if (shift >= 28) {
            connection.close();
            return;
          }
        }
        if ((buffer[cursor - 1] & 128) || cursor + size > buffer.length) {
          if (size > 1_000_000) connection.close();
          break;
        }
        handle(buffer[offset], buffer.subarray(cursor, cursor + size));
        offset = cursor + size;
      }
      buffer = buffer.slice(offset);
    };
    connection.onerror = () => connection.close();
    connection.onclose = () => {
      clearTimeout(handshake);
      clearInterval(heartbeat);
      updateReceivers = undefined;
      if (stopped) return;
      onStatus('Reconnecting');
      const delay = Math.min(120_000, 4000 * 2 ** failures++);
      reconnect = setTimeout(open, delay + Math.random() * 1000);
    };
  }

  open();
  return {
    setReceivers(receivers) {
      wanted = new Set([...receivers].filter((call) => /^[A-Z0-9/-]{1,24}$/.test(call))
        .map((call) => RECEIVER_PREFIX + call.replaceAll('/', '.')));
      updateReceivers?.();
    },
    stop() {
      stopped = true;
      updateReceivers = undefined;
      clearTimeout(reconnect);
      socket?.close();
    },
  };
}
