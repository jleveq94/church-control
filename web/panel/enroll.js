// The Crestron panel bootstrap page. The on-panel CH5 shell frames this (same for every panel); only
// the ?token in the URL differs. It holds a heartbeat to the Core so the panel shows up in Church
// Control the moment it powers on, and it shows whichever station the Core has assigned to this panel
// — switching live, with no new project to load. It runs standalone (no modules) so it stays simple.
(function () {
  var token = (new URLSearchParams(location.search)).get('token') || '';
  var f = document.getElementById('f');
  var msg = document.getElementById('msg'), t = document.getElementById('t'), s = document.getElementById('s');
  var current = null; // the station id framed right now, or null for the holding screen
  var lastSeen = 0;   // when the framed station page was loaded or last heard from

  // Tell the on-panel shell (our parent) we're alive, so its "Core is gone" watchdog stays quiet.
  function beat(state) {
    if (window.parent === window) return;
    try { window.parent.postMessage({ cc: 'panel', state: state, station: token }, '*'); } catch (e) {}
  }
  // Relay the framed station page's own heartbeat up to the shell too.
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.cc !== 'panel') return;
    lastSeen = Date.now();
    if (window.parent !== window) { try { window.parent.postMessage(d, '*'); } catch (err) {} }
  });

  function show(title, sub) { t.textContent = title; s.textContent = sub || ''; msg.style.display = 'flex'; }
  function hide() { msg.style.display = 'none'; }

  // The station page beats every 10 s. If it goes quiet while the Core still answers us (it was caught
  // half-loaded by a Core restart, say), nothing else would reload it: the shell only watches us.
  function frame(station) {
    if (station === current && !(station && Date.now() - lastSeen > 35000)) return;
    lastSeen = Date.now();
    current = station;
    if (station) { hide(); f.style.display = 'block'; f.src = '/p/' + encodeURIComponent(station) + '?shell=ch5&t=' + Date.now(); }
    else { f.style.display = 'none'; f.src = 'about:blank'; }
  }

  function poll() {
    fetch('/api/crestron/enroll?token=' + encodeURIComponent(token) + '&t=' + Date.now(), { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        beat('alive'); // the Core answered → connected, from the shell's point of view
        if (!token || !d.known) {
          frame(null);
          show('This panel isn\u2019t set up yet',
            'In Church Control, open Stations \u2192 Crestron panels and add this panel, then assign it to a station. This panel\u2019s id is ' + (token || 'unknown') + '.');
          return;
        }
        if (d.station) { frame(d.station); }
        else {
          frame(null);
          show('Connected to ' + (d.coreName || 'Church Control'),
            'Assign \u201c' + (d.label || 'this panel') + '\u201d to a station in Church Control \u2192 Stations \u2192 Crestron panels. It will appear here on its own.');
        }
      })
      .catch(function () { /* Core unreachable: the shell reloads us when it notices the silence. */ });
  }

  setInterval(poll, 4000);
  poll();
})();
