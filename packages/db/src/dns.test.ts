// MONGODB_DNS_SERVERS: opt-in DNS servers for mongodb+srv:// lookups. A tiny DNS server on
// 127.0.0.1 answers the driver's real SRV and TXT queries, so nothing leaves the machine.
import { type Socket, createSocket } from 'node:dgram';
import dns from 'node:dns';
import { lookup } from 'node:dns/promises';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseConnectionError, createDatabase } from './connection';
import { applyMongoDnsServers, isSrvConnectionString } from './dns';
import type { DbLogger } from './logger';

const originalServers = dns.getServers();
afterEach(() => dns.setServers(originalServers));

describe('applyMongoDnsServers', () => {
  it('changes nothing when the setting is absent or the URI does not use SRV', () => {
    expect(applyMongoDnsServers('mongodb+srv://cluster0.example.mongodb.net/', [])).toBe('unchanged');
    expect(applyMongoDnsServers('mongodb://127.0.0.1:27017/x', ['8.8.8.8'])).toBe('ignored-not-srv');
    expect(dns.getServers()).toEqual(originalServers);
  });

  it("points Node's resolver at the configured servers for mongodb+srv:// URIs", () => {
    expect(
      applyMongoDnsServers('mongodb+srv://cluster0.example.mongodb.net/', ['192.0.2.1', '192.0.2.2:5353']),
    ).toBe('applied');
    expect(dns.getServers()).toEqual(['192.0.2.1', '192.0.2.2:5353']);
  });

  it("leaves the operating system's resolver (dns.lookup) alone", async () => {
    // Unreachable documentation addresses: anything still answering comes from the OS resolver.
    applyMongoDnsServers('mongodb+srv://cluster0.example.mongodb.net/', ['192.0.2.1']);
    const addresses = await lookup('localhost', { all: true });
    expect(addresses.some((a) => a.address === '127.0.0.1' || a.address === '::1')).toBe(true);
  });

  it('recognises SRV connection strings', () => {
    expect(isSrvConnectionString(' mongodb+srv://cluster0.example.mongodb.net/')).toBe(true);
    expect(isSrvConnectionString('MONGODB+SRV://cluster0.example.mongodb.net/')).toBe(true);
    expect(isSrvConnectionString('mongodb://a,b/?replicaSet=rs0')).toBe(false);
  });
});

// --- A minimal DNS server answering SRV and TXT for one test cluster --------------------------

const CLUSTER = 'cluster0.aivanta-test.example';
const SRV_NAME = `_mongodb._tcp.${CLUSTER}`;
const TYPE_TXT = 16;
const TYPE_SRV = 33;

function readName(message: Buffer, offset: number): { name: string; end: number } {
  const labels: string[] = [];
  let i = offset;
  while ((message[i] ?? 0) !== 0) {
    const length = message[i] ?? 0;
    labels.push(message.subarray(i + 1, i + 1 + length).toString('ascii'));
    i += 1 + length;
  }
  return { name: labels.join('.'), end: i + 1 };
}

const encodeName = (name: string) =>
  Buffer.concat([
    ...name
      .split('.')
      .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, 'ascii')])),
    Buffer.from([0]),
  ]);

function resourceRecord(type: number, data: Buffer): Buffer {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(0xc00c, 0); // name: pointer to the question
  head.writeUInt16BE(type, 2);
  head.writeUInt16BE(1, 4); // class IN
  head.writeUInt32BE(60, 6); // TTL
  head.writeUInt16BE(data.length, 10);
  return Buffer.concat([head, data]);
}

function respond(query: Buffer): { reply: Buffer; asked: string } {
  const { name, end } = readName(query, 12);
  const type = query.readUInt16BE(end);
  const answers: Buffer[] = [];
  if (type === TYPE_SRV && name.toLowerCase() === SRV_NAME) {
    for (const target of ['node-1', 'node-2', 'node-3']) {
      const fixed = Buffer.alloc(6);
      fixed.writeUInt16BE(0, 0); // priority
      fixed.writeUInt16BE(0, 2); // weight
      fixed.writeUInt16BE(27017, 4); // port
      answers.push(
        resourceRecord(TYPE_SRV, Buffer.concat([fixed, encodeName(`${target}.aivanta-test.example`)])),
      );
    }
  } else if (type === TYPE_TXT && name.toLowerCase() === CLUSTER) {
    // An option the driver refuses in TXT records: connecting stops right after both lookups,
    // before any host is contacted.
    const text = Buffer.from('notAllowed=1', 'ascii');
    answers.push(resourceRecord(TYPE_TXT, Buffer.concat([Buffer.from([text.length]), text])));
  }
  const header = Buffer.alloc(12);
  query.copy(header, 0, 0, 2); // ID
  const recursionDesired = query.readUInt16BE(2) & 0x0100;
  header.writeUInt16BE(0x8000 | 0x0400 | recursionDesired | 0x0080 | (answers.length ? 0 : 3), 2);
  header.writeUInt16BE(1, 4); // one question
  header.writeUInt16BE(answers.length, 6);
  const question = query.subarray(12, end + 4);
  return {
    reply: Buffer.concat([header, question, ...answers]),
    asked: `${type === TYPE_SRV ? 'SRV' : type === TYPE_TXT ? 'TXT' : type} ${name.toLowerCase()}`,
  };
}

describe('connecting with MONGODB_DNS_SERVERS', () => {
  let server: Socket;
  let port = 0;
  const asked: string[] = [];

  beforeAll(async () => {
    server = createSocket('udp4');
    server.on('message', (message, from) => {
      const { reply, asked: question } = respond(message);
      asked.push(question);
      server.send(reply, from.port, from.address);
    });
    await new Promise<void>((resolve) => server.bind(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('resolves the SRV and TXT records through the configured server before connecting', async () => {
    const logs: string[] = [];
    const logger: DbLogger = {
      debug: () => undefined,
      info: (_obj, msg) => logs.push(msg ?? ''),
      warn: () => undefined,
      error: () => undefined,
    };
    const db = createDatabase(
      {
        uri: `mongodb+srv://${CLUSTER}/`,
        dbName: 'dns_test',
        dnsServers: [`127.0.0.1:${port}`],
        connectRetries: 1,
        serverSelectionTimeoutMS: 1_000,
      },
      logger,
    );
    const failure = await db.connect().catch((err: unknown) => err);

    expect(asked).toEqual(expect.arrayContaining([`SRV ${SRV_NAME}`, `TXT ${CLUSTER}`]));
    expect(logs).toContain('MongoDB SRV lookups use the configured DNS servers');
    // The driver's own SRV rules still apply to what the configured server returns.
    expect(failure).toBeInstanceOf(DatabaseConnectionError);
    expect((failure as Error).message).toMatch(/Text record/i);
    await db.disconnect();
  });
});
