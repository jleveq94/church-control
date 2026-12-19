// WebSocket connection to the runtime with automatic reconnect and resubscribe.
export class Live {
  constructor({ hello = {}, onVals, onStatus, onMessage, wsUrl } = {}) {
    this.hello = hello; this.onVals = onVals; this.onStatus = onStatus; this.onMessage = onMessage;
    this.subs = new Set(); this.all = false; this.ws = null; this.delay = 500;
    this.wsUrl = wsUrl || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
    this.connect();
  }
  connect() {
    const ws = this.ws = new WebSocket(this.wsUrl);
    ws.onopen = () => {
      this.delay = 500;
      if (this.onStatus) this.onStatus(true);
      ws.send(JSON.stringify({ t: 'hello', ...this.hello }));
      if (this.all || this.subs.size) ws.send(JSON.stringify({ t: 'sub', all: this.all, addrs: [...this.subs] }));
    };
    ws.onmessage = ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'vals') { if (this.onVals) this.onVals(m.vals); }
      else if (this.onMessage) this.onMessage(m);
    };
    ws.onclose = () => {
      if (this.onStatus) this.onStatus(false);
      setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(5000, this.delay * 2);
    };
    ws.onerror = () => {};
  }
  send(msg) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg)); }
  subscribe(addrs) {
    const fresh = addrs.filter(a => a && !this.subs.has(a));
    fresh.forEach(a => this.subs.add(a));
    if (fresh.length) this.send({ t: 'sub', addrs: fresh });
  }
  subscribeAll() { this.all = true; this.send({ t: 'sub', all: true }); }
  resetSubs(addrs) {
    if (this.subs.size) this.send({ t: 'unsub', addrs: [...this.subs] });
    this.subs = new Set();
    this.subscribe(addrs);
  }
}
