// flymy-site.js - the page side of the FlyMyAI host bridge (ARTIFACTS.md 11.1).
//
// A site runs in a sandboxed frame with an opaque origin: it holds no keys and no cookies.
// Everything it asks the platform for goes through the page that frames it (app.flymy.ai),
// which checks the call against the calls this version declared and decides who pays.
//
//   const out = await flymy.call("decide", { state: "..." })
//   const conn = await flymy.connect("avatar")   // a server call with connect: true
//   fetch(conn.url + "/health"); new WebSocket(conn.ws_url + "/talk")
//   const mic = await flymy.microphone.start({ sampleRate: 16000, onChunk: (pcm16) => ..., onEnd })
//   mic.stop()
//   flymy.available   // false when the page is opened outside a FlyMyAI frame
//
// connect opens a session with the owner's on-demand server through the compute relay
// (protocol flymy.compute-relay/v1): url and ws_url carry a ticket for this page, expire at
// expires_at, and wake the server on the first request.
//
// microphone (flymy.media-bridge/v1): a framed page has an opaque origin, where browsers refuse
// getUserMedia, so the page that frames it captures the microphone on its own origin - only when
// this version declares "permissions": ["microphone"], with the browser's prompt and an
// indicator the visitor can stop - and sends mono PCM16 chunks (Int16Array) at the asked rate.
// Outside a frame the page captures itself, with the same API.
(function () {
  "use strict";
  var TIMEOUT_MS = 120000;
  var pending = {};
  var counter = 0;
  var framed = window.parent && window.parent !== window;
  // The signed segment of this page's own URL (/sites/v/<token>/...). The app answers only
  // calls that carry the token of the page it loaded, so a page the frame was navigated to
  // cannot spend on this site's calls.
  var frameToken = (window.location.pathname.match(/\/(?:sites|artifacts)\/v\/([^/]+)\//) || [])[1] || "";

  function newId() {
    counter += 1;
    var random = Math.random().toString(36).slice(2, 10);
    return "c" + Date.now().toString(36) + counter.toString(36) + random;
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.type !== "flymy:result" || typeof data.id !== "string") return;
    var entry = pending[data.id];
    if (!entry) return;
    delete pending[data.id];
    clearTimeout(entry.timer);
    if (data.ok) entry.resolve(data.output);
    else entry.reject(Object.assign(new Error((data.error && data.error.message) || "call failed"), {
      code: (data.error && data.error.code) || "call_failed",
    }));
  });

  function call(name, input) {
    if (!framed) {
      return Promise.reject(Object.assign(new Error("open this page on FlyMyAI to use platform calls"), {
        code: "not_framed",
      }));
    }
    return new Promise(function (resolve, reject) {
      var id = newId();
      var timer = setTimeout(function () {
        delete pending[id];
        reject(Object.assign(new Error("the call took too long"), { code: "timeout" }));
      }, TIMEOUT_MS);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      window.parent.postMessage({ type: "flymy:call", id: id, name: String(name), input: input || {}, frame: frameToken }, "*");
    });
  }

  function connect(name) {
    // The same bridge message as call: the manifest entry (connect: true) makes it a session.
    return call(name, {});
  }

  // ---------- microphone (flymy.media-bridge/v1) ----------

  var START_TIMEOUT_MS = 60000; // the browser's permission prompt may wait for the visitor
  var media = {};

  function failure(code, message) {
    return Object.assign(new Error(message || code), { code: code });
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data.type !== "string" || data.type.indexOf("flymy:media:") !== 0) return;
    var entry = typeof data.id === "string" ? media[data.id] : null;
    if (!entry) return;
    if (data.type === "flymy:media:started") entry.started(entry.frame ? data : data.sampleRate);
    else if (data.type === "flymy:media:frame" && entry.frame) entry.frame(data);
    else if (data.type === "flymy:media:chunk" && entry.chunk) entry.chunk(data.pcm16);
    else if (data.type === "flymy:media:error") entry.failed(failure(data.code || "unavailable", data.message));
    else if (data.type === "flymy:media:ended") entry.ended(data.reason || "stopped");
  });

  function bridgedMicrophone(rate, onChunk, onEnd) {
    return new Promise(function (resolve, reject) {
      var id = newId();
      var settled = false;
      var handle = {
        sampleRate: rate,
        stop: function () {
          if (!media[id]) return;
          delete media[id];
          window.parent.postMessage({ type: "flymy:media", id: id, action: "stop", token: frameToken }, "*");
        },
      };
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        handle.stop();
        reject(failure("timeout", "the microphone did not start"));
      }, START_TIMEOUT_MS);
      media[id] = {
        started: function (sampleRate) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          handle.sampleRate = Number(sampleRate) || rate;
          resolve(handle);
        },
        chunk: function (buffer) {
          if (settled && onChunk && buffer instanceof ArrayBuffer) onChunk(new Int16Array(buffer));
        },
        failed: function (error) {
          delete media[id];
          if (settled) { if (onEnd) onEnd(error.code); return; }
          settled = true;
          clearTimeout(timer);
          reject(error);
        },
        ended: function (reason) {
          delete media[id];
          if (!settled) { settled = true; clearTimeout(timer); reject(failure("ended", reason)); return; }
          if (onEnd) onEnd(reason);
        },
      };
      window.parent.postMessage(
        { type: "flymy:media", id: id, action: "start", kind: "microphone", sampleRate: rate, token: frameToken },
        "*"
      );
    });
  }

  function localMicrophone(rate, onChunk, onEnd) {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(failure("unavailable", "this browser gives the page no microphone"));
    }
    return navigator.mediaDevices
      .getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
      .then(function (stream) {
        var ctx = new Ctx();
        var source = ctx.createMediaStreamSource(stream);
        var proc = ctx.createScriptProcessor(2048, 1, 1);
        var carry = 0;
        var live = true;
        proc.onaudioprocess = function (ev) {
          if (!live) return;
          var input = ev.inputBuffer.getChannelData(0);
          var ratio = ctx.sampleRate / rate;
          var out = new Int16Array(Math.max(0, Math.floor((input.length - carry) / ratio)));
          var pos = carry;
          var n = 0;
          while (n < out.length && pos + ratio <= input.length + 1e-6) {
            var a = Math.floor(pos), b = Math.min(input.length, Math.max(a + 1, Math.floor(pos + ratio)));
            var sum = 0;
            for (var j = a; j < b; j++) sum += input[j];
            var v = Math.max(-1, Math.min(1, sum / (b - a)));
            out[n++] = v < 0 ? v * 32768 : v * 32767;
            pos += ratio;
          }
          carry = Math.max(0, pos - input.length);
          if (onChunk && n) onChunk(n === out.length ? out : out.subarray(0, n));
        };
        source.connect(proc);
        proc.connect(ctx.destination); // the processor outputs silence; Chrome runs it only when connected
        stream.getTracks().forEach(function (track) {
          track.addEventListener("ended", function () { if (live) { stop(); if (onEnd) onEnd("revoked"); } });
        });
        function stop() {
          if (!live) return;
          live = false;
          try { source.disconnect(); proc.disconnect(); } catch (e) { /* already gone */ }
          stream.getTracks().forEach(function (track) { track.stop(); });
          ctx.close();
        }
        return { sampleRate: rate, stop: stop };
      }, function (error) {
        var name = error && error.name;
        throw failure(name === "NotAllowedError" ? "denied" : "unavailable", (error && error.message) || name);
      });
  }

  var microphone = Object.freeze({
    start: function (options) {
      options = options || {};
      var rate = Math.round(Number(options.sampleRate || 16000));
      if (!(rate >= 8000 && rate <= 48000)) return Promise.reject(failure("bad_request", "sampleRate is 8000 to 48000"));
      var onChunk = typeof options.onChunk === "function" ? options.onChunk : null;
      var onEnd = typeof options.onEnd === "function" ? options.onEnd : null;
      return framed ? bridgedMicrophone(rate, onChunk, onEnd) : localMicrophone(rate, onChunk, onEnd);
    },
  });

  // Camera frames are pulled: one JPEG <=256 KiB in flight, no frame queue.
  var camera = Object.freeze({
    start: function (options) {
      options = options || {};
      if (!framed) return Promise.reject(failure("not_framed", "open this page on FlyMyAI to use the camera bridge"));
      return new Promise(function (resolve, reject) {
        var id = newId(), started = false, waiting = null, frameTimer = null;
        var onEnd = typeof options.onEnd === "function" ? options.onEnd : null;
        function finish(reason, error) {
          if (!media[id]) return;
          delete media[id];
          clearTimeout(timer);
          clearTimeout(frameTimer);
          window.parent.postMessage({ type: "flymy:media", id: id, action: "stop", token: frameToken }, "*");
          var problem = error || failure("ended", reason);
          if (!started) reject(problem);
          if (waiting) { waiting.reject(problem); waiting = null; }
          if (onEnd) onEnd(reason);
        }
        var handle = {
          width: 0, height: 0,
          stop: function () { finish("stopped"); },
          nextFrame: function () {
            if (!media[id]) return Promise.reject(failure("ended", "the camera has stopped"));
            if (waiting) return Promise.reject(failure("busy", "one camera frame is already pending"));
            return new Promise(function (done, failed) {
              waiting = { resolve: done, reject: failed };
              frameTimer = setTimeout(function () { finish("unavailable", failure("timeout", "no camera frame arrived")); }, 10000);
              window.parent.postMessage({ type: "flymy:media", id: id, action: "frame", token: frameToken }, "*");
            });
          }
        };
        var timer = setTimeout(function () { finish("unavailable", failure("timeout", "the camera did not start")); }, START_TIMEOUT_MS);
        media[id] = {
          started: function (data) {
            if (started) return;
            if (data.kind !== "camera" || !Number.isInteger(data.width) || !Number.isInteger(data.height) || data.width < 1 || data.width > 640 || data.height < 1 || data.height > 480) {
              finish("unavailable", failure("bad_request", "invalid camera dimensions")); return;
            }
            started = true;
            clearTimeout(timer);
            handle.width = data.width; handle.height = data.height;
            resolve(handle);
          },
          frame: function (data) {
            if (!waiting) return;
            if (!(data.jpeg instanceof ArrayBuffer) || data.jpeg.byteLength < 1 || data.jpeg.byteLength > 262144 || data.width !== handle.width || data.height !== handle.height) {
              finish("unavailable", failure("bad_request", "invalid camera frame")); return;
            }
            clearTimeout(frameTimer);
            var next = waiting; waiting = null;
            next.resolve({ jpeg: data.jpeg, width: data.width, height: data.height });
          },
          failed: function (error) { finish(error.code, error); },
          ended: function (reason) { finish(reason); }
        };
        window.parent.postMessage({ type: "flymy:media", id: id, action: "start", kind: "camera", token: frameToken }, "*");
      });
    }
  });

  window.flymy = Object.freeze({
    call: call,
    connect: connect,
    microphone: microphone,
    camera: camera,
    available: framed,
    version: "1.3",
  });

  // Our sandbox gives the page an opaque origin ("null"), and a browser refuses
  // new Worker("https://...") from such a page as cross-origin. Start the same script
  // from a blob worker instead: the blob inherits the page's origin and imports the
  // real URL (site files are served with CORS * and CORP cross-origin), so libraries
  // that spawn workers from files keep working, also in a cross-origin isolated site.
  // Inside the worker, import.meta.url is the real URL; self.location is the blob.
  if (self.origin === "null" && typeof window.Worker === "function" && !window.Worker.flymyPatched) {
    var NativeWorker = window.Worker;
    var PatchedWorker = function Worker(scriptURL, options) {
      var url;
      try {
        url = new URL(String(scriptURL), document.baseURI);
      } catch (e) {
        return new NativeWorker(scriptURL, options);
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") return new NativeWorker(scriptURL, options);
      var isModule = !!(options && options.type === "module");
      // Chrome refuses a module worker from a blob in an opaque origin, so a module worker
      // starts as a classic blob that dynamic-imports the real module. Messages that arrive
      // before the module has loaded are held and replayed, so none are lost.
      var source = isModule
        ? 'var q=[],hold=function(e){e.stopImmediatePropagation();q.push(e)};' +
          'self.addEventListener("message",hold);' +
          "import(" + JSON.stringify(url.href) + ").then(function(){" +
          'self.removeEventListener("message",hold);' +
          'q.forEach(function(e){self.dispatchEvent(new MessageEvent("message",{data:e.data,ports:e.ports}))})' +
          "},function(err){setTimeout(function(){throw err})});\n"
        : "importScripts(" + JSON.stringify(url.href) + ");\n";
      var blobURL = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
      setTimeout(function () { URL.revokeObjectURL(blobURL); }, 60000);
      var classicOptions = options && options.name ? { name: options.name } : undefined;
      return new NativeWorker(blobURL, classicOptions);
    };
    PatchedWorker.prototype = NativeWorker.prototype;
    PatchedWorker.flymyPatched = true;
    window.Worker = PatchedWorker;
  }
})();
