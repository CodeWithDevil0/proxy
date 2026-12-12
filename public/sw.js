/*global $scramjetController*/
// Service Worker Scramjet, servi a la racine (/sw.js) : son scope est donc "/",
// ce qui couvre le prefixe des frames (/~/sj/<controllerId>/<frameId>/).
//
// controller.sw.js expose shouldRoute() et route() sur la globale
// $scramjetController. shouldRoute ne repond vrai que pour le prefixe des
// frames : tout le reste (interface, assets, /wisp/) passe au reseau normal.

importScripts("/controller/controller.sw.js");

self.addEventListener("install", function () {
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", function (event) {
  if ($scramjetController.shouldRoute(event)) {
    event.respondWith($scramjetController.route(event));
  }
});
