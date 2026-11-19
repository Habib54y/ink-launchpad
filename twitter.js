/* Kakya Trade — Twitter (X) connect scaffolding.
   Twitter OAuth 2.0 needs (a) a Twitter developer app with a client ID and
   (b) a backend (or serverless function) to exchange the authorization code
   for an access token, because the client secret must never ship in a
   static site. This file implements the full client side (PKCE) and stops
   clearly at the step that needs the site owner's keys + backend.
   To enable: set TWITTER_CLIENT_ID below and TWITTER_TOKEN_ENDPOINT to your
   backend endpoint, then re-publish. Until then the button explains what is
   missing. Nothing is faked: the profile shows "not connected" until a real
   Twitter account is linked.
*/
(function () {
  "use strict";

  // >>> SITE OWNER: fill these in to enable Twitter connect <<<
  var TWITTER_CLIENT_ID = ""; // e.g. "aBcDeFgHiJkLmNoPqRsTuVwXyZ"
  var TWITTER_TOKEN_ENDPOINT = ""; // backend endpoint that exchanges the code for a token

  function sha256(buf) {
    return crypto.subtle.digest("SHA-256", buf);
  }
  function base64url(bytes) {
    var bin = "";
    var arr = new Uint8Array(bytes);
    for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function randomString(len) {
    var arr = new Uint8Array(len);
    crypto.getRandomValues(arr);
    return base64url(arr.buffer);
  }

  async function connect(statusEl) {
    function note(msg) { if (statusEl) statusEl.textContent = msg; }
    if (!TWITTER_CLIENT_ID) {
      note("Twitter connect is not set up yet — the site owner needs to add their Twitter developer app keys (client ID) first.");
      return;
    }
    try {
      var verifier = randomString(64);
      var challenge = base64url(await sha256(new TextEncoder().encode(verifier)));
      var state = randomString(16);
      sessionStorage.setItem("kakya-tw-verifier", verifier);
      sessionStorage.setItem("kakya-tw-state", state);
      var redirect = window.location.origin + window.location.pathname;
      var url = "https://twitter.com/i/oauth2/authorize" +
        "?response_type=code" +
        "&client_id=" + encodeURIComponent(TWITTER_CLIENT_ID) +
        "&redirect_uri=" + encodeURIComponent(redirect) +
        "&scope=" + encodeURIComponent("tweet.read users.read offline.access") +
        "&state=" + encodeURIComponent(state) +
        "&code_challenge=" + encodeURIComponent(challenge) +
        "&code_challenge_method=S256";
      window.location.href = url;
    } catch (e) {
      note("Could not start Twitter connect: " + (e && e.message ? e.message : e));
    }
  }

  async function handleCallback(statusEl) {
    var params = new URLSearchParams(window.location.search);
    var code = params.get("code");
    var returnedState = params.get("state");
    if (!code) return;
    function note(msg) { if (statusEl) statusEl.textContent = msg; }
    var savedState = sessionStorage.getItem("kakya-tw-state");
    var verifier = sessionStorage.getItem("kakya-tw-verifier");
    if (!savedState || returnedState !== savedState) {
      note("Twitter sign-in failed: the state check did not match. Please try again.");
      return;
    }
    if (!TWITTER_TOKEN_ENDPOINT) {
      note("Twitter sent back a code, but there is no backend to exchange it for a token yet. " +
        "The site owner needs to add a token-exchange endpoint (with the Twitter app's client secret) before X login works.");
      sessionStorage.setItem("kakya-tw-pending-code", code);
      return;
    }
    try {
      var res = await fetch(TWITTER_TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code, code_verifier: verifier, redirect_uri: window.location.origin + window.location.pathname })
      });
      var data = await res.json();
      if (data && data.username) {
        localStorage.setItem("kakya-twitter", data.username);
        note("Twitter connected: @" + data.username);
      } else {
        note("Twitter connect failed: the token exchange did not return a username.");
      }
    } catch (e) {
      note("Twitter connect failed: " + (e && e.message ? e.message : e));
    }
  }

  function linkedUsername() { return localStorage.getItem("kakya-twitter"); }

  window.KakyaTwitter = { connect: connect, handleCallback: handleCallback, linkedUsername: linkedUsername };
})();
