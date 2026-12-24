'use strict';
// lib/offline/egressGuard.js — refuses every connection that leaves this
// machine. Loaded before anything else in the offline build:
//
//   node --require ./lib/offline/egressGuard.js server.js
//
// The container already runs without a network. This is the second lock: if
// someone attaches a network later, Halvor still does not call out, and the
// attempt is written to the log with the host it was meant for.
//
// Everything Node uses for TCP (fetch, http, https, tls, pg, SDKs) goes through
// net.Socket#connect, so that is the one place to stand. It runs before the
// name lookup, so a refused call does not send a DNS query either.

const net = require('net');
const dgram = require('dgram');

const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

function isLocal(host) {
  const h = String(host || 'localhost').toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost') return true;
  const family = net.isIP(h);
  return family ? LOOPBACK.check(h, family === 6 ? 'ipv6' : 'ipv4') : false;
}

// net.Socket#connect takes (options), (port, host), (path), or the array that
// net.connect() has already normalised.
function targetOf(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first && typeof first === 'object') return { path: first.path, host: first.host, port: first.port };
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first };
  return { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
}

function refused(what) {
  return Object.assign(new Error(`Refused: this server is offline and does not connect to ${what}`), { code: 'EOFFLINE' });
}

let installed = false;
function install({ log = (line) => console.warn(line) } = {}) {
  if (installed) return;
  installed = true;

  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function offlineConnect(...args) {
    const { path, host, port } = targetOf(args);
    // `path` is a Unix socket only when there is no host; http options carry a URL path.
    if ((path && !host && !port) || isLocal(host)) return connect.apply(this, args);
    log(`[offline] refused outbound connection to ${host}:${port}`);
    process.nextTick(() => this.destroy(refused(`${host}:${port}`)));
    return this;
  };

  // UDP is only ever DNS or telemetry here; nothing local uses it.
  dgram.Socket.prototype.send = function offlineSend(...args) {
    log('[offline] refused outbound UDP packet');
    const cb = args.find((a) => typeof a === 'function');
    const err = refused('any host over UDP');
    if (cb) process.nextTick(cb, err); else process.nextTick(() => this.emit('error', err));
  };
}

install();

module.exports = { install, isLocal, targetOf };
