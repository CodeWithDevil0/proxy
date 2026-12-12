(function (global) {
  "use strict";

  // Copie patchée de node_modules/unblocker/lib/client/unblocker-client.js
  // (servie par server.js AVANT le middleware unblocker).
  // Corrections :
  //  1. fixUrl accepte les non-strings (URL, etc.) — crash "urlStr.substr is not a function"
  //  2. initFetch ne mute plus resource.url (propriété en lecture seule) — crash
  //     "Cannot set property url of #<Request>"
  //  3. mode "path-based" (type CroxyProxy) : /chemin?__cpo=<base64url(origin)>
  //     → location.pathname reste le vrai chemin du site pour les SPA.

  function stripCpo(search) {
    var q = (search || "").replace(/^\?/, "");
    if (!q) return "";
    var parts = q.split("&").filter(function (p) {
      return p && p.indexOf("__cpo=") !== 0 && p.indexOf("__cpa=") !== 0;
    });
    return parts.length ? "?" + parts.join("&") : "";
  }

  function encodeCpo(origin) {
    var b = btoa(origin);
    return b.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function isPathMode(loc) {
    return (loc || location).search.indexOf("__cpo=") !== -1;
  }

  // URL distante → /chemin?query&__cpo=...
  function toPathBased(url) {
    var cpo = encodeCpo(url.origin);
    var search = stripCpo(url.search).replace(/^\?/, "");
    return (
      url.pathname +
      (search ? "?" + search + "&" : "?") +
      "__cpo=" +
      cpo +
      (url.hash || "")
    );
  }

  function fixUrl(urlStr, config, location) {
    urlStr = String(urlStr); // PATCH 1 : tolerate URL objects / non-string values
    var currentRemoteHref;
    if (location.pathname.substr(0, config.prefix.length) === config.prefix) {
      currentRemoteHref =
        location.pathname.substr(config.prefix.length) +
        location.search +
        location.hash;
    } else {
      // in case sites (such as youtube) manage to bypass our history wrapper
      currentRemoteHref = config.url;
    }

    // check if it's already proxied (root-relative)
    if (urlStr.substr(0, config.prefix.length) === config.prefix) {
      return urlStr;
    }

    var url = new URL(urlStr, currentRemoteHref);

    // check if it's already proxied (absolute)
    if (
      url.origin === location.origin &&
      url.pathname.substr(0, config.prefix.length) === config.prefix
    ) {
      return urlStr;
    }

    // don't break data: urls, about:blank, etc
    // todo: do modify ws: and wss: protocols
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return urlStr;
    }

    // Ne jamais laisser __cpo/__cpa partir vers le site distant
    if (url.search.indexOf("__cpo=") !== -1 || url.search.indexOf("__cpa=") !== -1) {
      var cleaned = stripCpo(url.search);
      url.search = cleaned === "?" ? "" : cleaned;
    }

    // sometimes websites are tricky and use the current host or hostname + a relative url
    // check hostname (ignoring port)
    if (url.hostname === location.hostname) {
      var currentRemoteUrl = new URL(currentRemoteHref);
      // set host (including port)
      url.host = currentRemoteUrl.host;
      // also keep the remote site's current protocol
      url.protocol = currentRemoteUrl.protocol;
      // todo: handle websocket protocols
    }
    // Mode path-based : on garde le vrai chemin du site dans l'URL du navigateur
    if (isPathMode(location)) return toPathBased(url);
    return config.prefix + url.href;
  }

  function initXMLHttpRequest(config, window) {
    if (!window.XMLHttpRequest) return;
    var _XMLHttpRequest = window.XMLHttpRequest;

    window.XMLHttpRequest = function (opts) {
      var xhr = new _XMLHttpRequest(opts);
      var _open = xhr.open;
      xhr.open = function () {
        var args = Array.prototype.slice.call(arguments);
        args[1] = fixUrl(args[1], config, location);
        return _open.apply(xhr, args);
      };
      return xhr;
    };
  }

  function initFetch(config, window) {
    if (!window.fetch) return;
    var _fetch = window.fetch;

    window.fetch = function (resource, init) {
      if (resource && resource.url) {
        // PATCH 2 : Request.url est en lecture seule — on reconstruit la requête
        // au lieu de la muter, en conservant method/headers/body + init éventuel.
        var fixedUrl = fixUrl(resource.url, config, location);
        if (fixedUrl !== resource.url) {
          try {
            var base = {
              method: resource.method,
              headers: resource.headers,
              body: resource.body,
              mode: resource.mode,
              credentials: resource.credentials,
              cache: resource.cache,
              redirect: resource.redirect,
              referrer: resource.referrer,
              referrerPolicy: resource.referrerPolicy,
              integrity: resource.integrity,
              signal: resource.signal,
            };
            if (init) {
              for (var key in init) {
                if (init[key] !== undefined) base[key] = init[key];
              }
            }
            resource = new Request(fixedUrl, base);
          } catch (e) {
            // repli : URL en chaîne (init reste applicable par _fetch)
            resource = fixedUrl;
          }
        }
      } else {
        resource = fixUrl(String(resource), config, location);
      }
      return _fetch(resource, init);
    };
  }

  // this prevents an initial request to the wrong (unproxied) URL
  // it is also important for <img> and <audio> elements that are only created in memory, and never added to the DOM
  function initCreateElement(config, window) {
    if (!window.document || !window.document.createElement) return;
    var _createElement = window.document.createElement;

    window.document.createElement = function (tagName, options) {
      if (tagName.toLowerCase() === "iframe") {
        initAppendBodyIframe(config, window);
      }
      var element = _createElement.call(window.document, tagName, options);
      Object.defineProperty(element, "src", {
        set: function (src) {
          delete element.src; // remove this setter so we don't get stuck in an infinite loop
          element.src = fixUrl(src, config, location);
        },
        configurable: true,
      });
      // todo: let a DOM mutation observer handle href attributes when they're added to the document
      Object.defineProperty(element, "href", {
        set: function (href) {
          delete element.href; // remove this setter so we don't get stuck in an infinite loop
          element.href = fixUrl(href, config, location);
        },
        configurable: true,
      });
      // todo: consider restoring the setter in case the client js changes the value later (does that happen?)
      return element;
    };
  }

  // js on some sites, such as youtube, uses an iframe to grab native APIs such as history, so we need to fix those also.
  // document.body isn't available when this script is first executed,
  // so we'll also try when createElement is called, but set a flag to ensure it only installs once
  function initAppendBodyIframe(config, window) {
    if (
      !window.document ||
      !window.document.body ||
      !window.document.body.appendChild ||
      window.document.body.unblockerIframeAppendListenerInstalled
    ) {
      return;
    }

    var _appendChild = window.document.body.appendChild;

    window.document.body.appendChild = function (element) {
      var ret = _appendChild.call(window.document.body, element);
      if (
        element.tagName &&
        element.tagName.toLowerCase() === "iframe" &&
        element.src === "about:blank" &&
        element.contentWindow
      ) {
        initForWindow(config, element.contentWindow);
      }
      return ret;
    };
    window.document.body.unblockerIframeAppendListenerInstalled = true;
  }

  function initWebSockets(config, window) {
    if (!window.WebSocket) return;
    var _WebSocket = window.WebSocket;
    var prefix = config.prefix;
    var proxyHost = location.host;
    var isSecure = location.protocol === "https";
    var target = location.pathname.substr(prefix.length);
    var targetURL = new URL(target);

    // ws:// or wss:// then at least one char for location,
    // then either the end or a path
    var reWsUrl = /^ws(s?):\/\/([^/]+)($|\/.*)/;

    window.WebSocket = function (url, protocols) {
      var parsedUrl = url.match(reWsUrl);
      if (parsedUrl) {
        var wsSecure = parsedUrl[1];
        // force downgrade if wss:// is called on insecure page
        // (in case the proxy only supports http)
        var wsProto = isSecure ? "ws" + wsSecure + "://" : "ws://";
        var wsHost = parsedUrl[2];
        // deal with "relative" js that uses the current url rather than a hard-coded one
        if (wsHost === location.host || wsHost === location.hostname) {
          // todo: handle situation where ws hostname === location.hostname but ports differ
          wsHost = targetURL.host;
        }
        var wsPath = parsedUrl[3];
        // prefix the websocket with the proxy server
        return new _WebSocket(
          wsProto +
            proxyHost +
            prefix +
            "http" +
            wsSecure +
            "://" +
            wsHost +
            wsPath,
        );
      }
      // fallback in case the regex failed
      return new _WebSocket(url, protocols);
    };
  }

  // todo: figure out how youtube bypasses this
  // notes: look at bindHistoryStateFunctions_ - it looks like it checks the contentWindow.history of an iframe *fitst*, then it's __proto__, then the global history api
  //        - so, we need to inject this into iframes also
  function initPushState(config, window) {
    if (!window.history || !window.history.pushState) return;

    var _pushState = window.history.pushState;
    window.history.pushState = function (state, title, url) {
      if (url) {
        url = fixUrl(url, config, location);
        config.url = new URL(url, config.url);
        // config.url sert de base de résolution : il ne doit pas contenir __cpo
        if (config.url.search.indexOf("__cpo=") !== -1) {
          var cleanedBase = stripCpo(config.url.search);
          config.url.search = cleanedBase === "?" ? "" : cleanedBase;
        }
        return _pushState.call(history, state, title, url);
      }
    };

    if (!window.history.replaceState) return;
    var _replaceState = window.history.replaceState;
    window.history.replaceState = function (state, title, url) {
      if (url) {
        url = fixUrl(url, config, location);
        config.url = new URL(url, config.url);
        // config.url sert de base de résolution : il ne doit pas contenir __cpo
        if (config.url.search.indexOf("__cpo=") !== -1) {
          var cleanedBase = stripCpo(config.url.search);
          config.url.search = cleanedBase === "?" ? "" : cleanedBase;
        }
        return _replaceState.call(history, state, title, url);
      }
    };
  }

  function initForWindow(config, window) {
    console.log("begin unblocker client scripts", config, window);
    initXMLHttpRequest(config, window);
    initFetch(config, window);
    initCreateElement(config, window);
    initAppendBodyIframe(config, window);
    initWebSockets(config, window);
    initPushState(config, window);
    if (window === global) {
      // leave no trace
      delete global.unblockerInit;
    }
    console.log("unblocker client scripts initialized");
  }

  // either export things for testing or put the init method into the global scope to be called
  // with config by the next script tag in a browser
  /*globals module*/
  if (typeof module === "undefined") {
    global.unblockerInit = initForWindow;
  } else {
    module.exports = {
      initForWindow: initForWindow,
      fixUrl: fixUrl,
    };
  }
})(this); // window in a browser, global in node.js
