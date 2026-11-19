/* Kakya Trade — frontend logic (ethers v6, no build step).
   Works read-only without a wallet (token list + prices from the public RPC).
   Trading needs MetaMask (or any injected wallet) on Ink mainnet / Ink Sepolia.
   All URLs are relative so the site works on GitHub Pages (and on a custom
   domain later). Contract addresses come from ./deployments.json.
*/
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var ZERO = "0x0000000000000000000000000000000000000000";
  var BPS = 10000n;
  var CREATOR_FEE_BPS = 3n; // 0.03%
  var SLIPPAGE_BPS = 500n; // 5%

  var NETWORKS = {
    ink: { key: "ink", chainId: 57073, name: "Ink Mainnet", rpc: "https://rpc-gel.inkonchain.com", explorer: "https://explorer.inkonchain.com" },
    "ink-sepolia": { key: "ink-sepolia", chainId: 763373, name: "Ink Sepolia", rpc: "https://rpc-gel-sepolia.inkonchain.com", explorer: "https://explorer-sepolia.inkonchain.com" },
    anvil: { key: "anvil", chainId: 31337, name: "Anvil (local)", rpc: "http://127.0.0.1:8545", explorer: "" }
  };

  var LAUNCHPAD_ABI = [
    "function createToken(string name,string symbol,string description,string imageURI,address referrer) payable returns (address)",
    "function buy(address token,uint256 minOut,address referrer) payable returns (uint256)",
    "function buyWithBalance(address token,uint256 ethAmount,uint256 minOut,address referrer) returns (uint256)",
    "function sell(address token,uint256 tokenAmount,uint256 minOut,address referrer) returns (uint256)",
    "function sellToBalance(address token,uint256 tokenAmount,uint256 minOut,address referrer) returns (uint256)",
    "function swapTokenForToken(address tokenIn,address tokenOut,uint256 tokenAmountIn,uint256 minOut,address referrer) returns (uint256)",
    "function deposit() payable",
    "function withdraw(uint256 amount)",
    "function claimFees()",
    "function setReferrer(address referrer)",
    "function getPrice(address token) view returns (uint256)",
    "function getTokenInfo(address token) view returns (address creator,uint256 virtualEthReserve,uint256 virtualTokenReserve,uint256 tokensSold,uint256 price,uint256 marketCap)",
    "function tokenMeta(address token) view returns (string name,string symbol,string description,string imageURI)",
    "function getAllTokens() view returns (address[]) ",
    "function tokenCount() view returns (uint256)",
    "function balanceOf(address user) view returns (uint256)",
    "function pointsOf(address user) view returns (uint256)",
    "function referrerOf(address user) view returns (address)",
    "function referralCount(address user) view returns (uint256)",
    "function referralFeesEarned(address user) view returns (uint256)",
    "function pendingFees(address user) view returns (uint256)",
    "function launchFee() view returns (uint256)",
    "function getProfile(address user) view returns (address referrer,uint256 referrals,uint256 referralFees,uint256 userPoints,uint256 vaultBalance,uint256 tokensCreated,uint256 trades)",
    "event TokenCreated(address indexed token,address indexed creator,string name,string symbol)",
    "event Buy(address indexed token,address indexed buyer,uint256 ethIn,uint256 tokensOut)",
    "event Sell(address indexed token,address indexed seller,uint256 tokensIn,uint256 ethOut)",
    "event Swap(address indexed tokenIn,address indexed tokenOut,address indexed trader,uint256 tokenAmountIn,uint256 tokensOut)",
    "event PointsEarned(address indexed user,string action,uint256 amount)"
  ];
  var ERC20_ABI = [
    "function name() view returns (string)",
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
    "function balanceOf(address) view returns (uint256)",
    "function allowance(address owner,address spender) view returns (uint256)",
    "function approve(address spender,uint256 amount) returns (bool)"
  ];
  var PERPS_ABI = [
    "function openPosition(bool isLong,uint256 sizeUsd) payable returns (uint256)",
    "function closePosition(uint256 id) returns (uint256)",
    "function liquidate(uint256 id)",
    "function getPrice() view returns (int256,uint256)",
    "function getPositionPnl(uint256 id) view returns (int256)",
    "function isLiquidatable(uint256 id) view returns (bool)",
    "function getMarginUsd(uint256 id) view returns (int256)",
    "function getTraderPositions(address trader) view returns (uint256[])",
    "function positions(uint256 id) view returns (address trader,bool isLong,uint256 collateral,uint256 sizeUsd,uint256 entryPrice,uint256 openedAt,bool open)",
    "function poolBalance() view returns (uint256)"
  ];

  var state = {
    network: NETWORKS.ink,
    deployments: {},
    readProvider: null,
    signer: null,
    account: null,
    launchpad: null,      // read contract
    launchpadWrite: null, // signer contract
    perps: null,
    perpsWrite: null,
    tokens: [],           // {address,name,symbol,description,imageURI,creator,price,mcap,sold}
    selected: null,
    buyMode: true,
    perpLong: true,
    referrer: null        // from ?ref=
  };

  function status(msg, isError) {
    var el = $("status");
    el.textContent = msg || "";
    el.className = "status" + (isError ? " error" : "");
  }
  function short(addr) {
    return addr ? addr.slice(0, 6) + "…" + addr.slice(-4) : "—";
  }
  function fmtEth(wei) {
    try { return trimNum(ethers.formatEther(wei)); } catch (e) { return "—"; }
  }
  function trimNum(s) {
    // Trim trailing zeros for display, keep up to 10 significant decimals.
    if (s.indexOf(".") === -1) return s;
    var parts = s.split(".");
    var dec = parts[1].replace(/0+$/, "");
    if (dec.length > 10) dec = dec.slice(0, 10);
    return dec ? parts[0] + "." + dec : parts[0];
  }
  function fmtUsd(wei18) {
    // 18-decimal USD value -> $x,xxx.xx
    try {
      var v = Number(ethers.formatEther(wei18));
      return "$" + v.toLocaleString("en-US", { maximumFractionDigits: 2 });
    } catch (e) { return "—"; }
  }
  function fmtPrice(weiPerToken) {
    // wei per token is tiny (e.g. 3e10 wei = 0.00000003 ETH). Show it compactly.
    try {
      var eth = ethers.formatEther(weiPerToken);
      var n = Number(eth);
      if (n === 0) return "0 ETH";
      if (n < 0.000001) return n.toExponential(2) + " ETH";
      return trimNum(eth) + " ETH";
    } catch (e) { return "—"; }
  }

  // ---------- tabs ----------
  document.querySelectorAll(".tab").forEach(function (btn) {
    btn.addEventListener("click", function () { showTab(btn.dataset.tab); });
  });
  function showTab(name) {
    document.querySelectorAll(".tab").forEach(function (b) { b.classList.toggle("active", b.dataset.tab === name); });
    document.querySelectorAll(".tab-panel").forEach(function (p) { p.classList.toggle("active", p.id === "tab-" + name); });
    if (name === "rewards") loadRewards();
    if (name === "referrals") loadReferrals();
    if (name === "profile") loadProfile();
    if (name === "trade") loadPerps();
  }
  document.querySelectorAll("[data-goto]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      showTab(btn.dataset.goto);
      document.querySelector(".tabs").scrollIntoView({ behavior: "smooth" });
    });
  });

  // ---------- network ----------
  function setNetwork(key) {
    state.network = NETWORKS[key] || NETWORKS.ink;
    $("net-ink").classList.toggle("active", key === "ink");
    $("net-sepolia").classList.toggle("active", key === "ink-sepolia");
    state.readProvider = new ethers.JsonRpcProvider(state.network.rpc);
    initContracts();
    loadTokens();
    loadPerps();
    var ex = $("ft-explorer");
    if (ex) ex.href = state.network.explorer || "https://explorer.inkonchain.com";
  }
  $("net-ink").addEventListener("click", function () { setNetwork("ink"); });
  $("net-sepolia").addEventListener("click", function () { setNetwork("ink-sepolia"); });

  function initContracts() {
    var dep = state.deployments[String(state.network.chainId)];
    var note = $("deploy-note");
    state.launchpad = null; state.launchpadWrite = null;
    state.perps = null; state.perpsWrite = null;
    if (!dep || !dep.launchpad) {
      note.classList.remove("hidden");
      note.innerHTML = "<strong>Launchpad is not deployed on " + state.network.name + " yet.</strong> " +
        "The contracts are built and tested locally. Once the owner deploys them here, this page will list tokens and enable trading. " +
        "Switch to the other network, or run a local node to test.";
      $("ft-contracts").textContent = "Not deployed on this network yet.";
      return;
    }
    note.classList.add("hidden");
    state.launchpad = new ethers.Contract(dep.launchpad, LAUNCHPAD_ABI, state.readProvider);
    if (state.signer) state.launchpadWrite = state.launchpad.connect(state.signer);
    if (dep.perps) {
      state.perps = new ethers.Contract(dep.perps, PERPS_ABI, state.readProvider);
      if (state.signer) state.perpsWrite = state.perps.connect(state.signer);
    }
    $("ft-contracts").textContent = "Launchpad: " + dep.launchpad +
      (dep.perps ? " · Perps: " + dep.perps : " · Perps: not deployed");
  }

  // ---------- wallet ----------
  async function connectWallet() {
    if (!window.ethereum) {
      status("No wallet found. Install MetaMask (or another injected wallet) and try again.", true);
      return;
    }
    try {
      var provider = new ethers.BrowserProvider(window.ethereum);
      var accounts = await provider.send("eth_requestAccounts", []);
      state.signer = await provider.getSigner();
      state.account = accounts[0];
      var chainId = Number((await provider.getNetwork()).chainId);
      // If the wallet is on a known network, follow it.
      if (chainId === 57073) setNetwork("ink");
      else if (chainId === 763373) setNetwork("ink-sepolia");
      else if (chainId === 31337) setNetwork("anvil");
      else status("Wallet is on an unknown chain (" + chainId + "). Switch to Ink to trade.", true);
      $("connect-btn").classList.add("hidden");
      var badge = $("wallet-badge");
      badge.textContent = short(state.account);
      badge.classList.remove("hidden");
      status("Connected: " + state.account);
      initContracts();
      // Record the referrer if the user arrived via a referral link.
      if (state.referrer && state.launchpadWrite) {
        try {
          var existing = await state.launchpadWrite.referrerOf(state.account);
          if (existing === ZERO) {
            var tx = await state.launchpadWrite.setReferrer(state.referrer);
            await tx.wait();
            status("Referrer recorded: " + short(state.referrer));
          }
        } catch (e) { /* referrer already set or rejected — not fatal */ }
      }
      loadTokens();
      loadProfile();
      loadRewards();
      loadReferrals();
      loadPerps();
    } catch (e) {
      status("Could not connect wallet: " + (e && e.message ? e.message : e), true);
    }
  }
  $("connect-btn").addEventListener("click", connectWallet);

  async function switchToNetwork() {
    if (!window.ethereum) return;
    var net = state.network;
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x" + net.chainId.toString(16) }]
      });
    } catch (e) {
      if (e && e.code === 4902) {
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId: "0x" + net.chainId.toString(16),
            chainName: net.name,
            nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
            rpcUrls: [net.rpc],
            blockExplorerUrls: net.explorer ? [net.explorer] : []
          }]
        });
      } else { throw e; }
    }
  }

  // ---------- tokens ----------
  async function loadTokens() {
    var list = $("token-list");
    if (!state.launchpad) {
      list.innerHTML = '<p class="muted">Launchpad is not deployed on this network yet — no tokens to show.</p>';
      $("stat-tokens").textContent = "0";
      return;
    }
    try {
      var dep = state.deployments[String(state.network.chainId)];
      var fromBlock = (dep && dep.deployedBlock) || 0;
      var events = await state.launchpad.queryFilter("TokenCreated", fromBlock);
      var tokens = [];
      for (var i = 0; i < events.length; i++) {
        var addr = events[i].args.token;
        try {
          var info = await state.launchpad.getTokenInfo(addr);
          var meta = await state.launchpad.tokenMeta(addr);
          tokens.push({
            address: addr, name: meta[0], symbol: meta[1], description: meta[2], imageURI: meta[3],
            creator: info[0], price: info[4], mcap: info[5], sold: info[3]
          });
        } catch (e) { /* skip unreadable tokens */ }
      }
      // Newest first.
      tokens.reverse();
      state.tokens = tokens;
      $("stat-tokens").textContent = String(tokens.length);
      renderTokens();
      refreshSwapOptions();
    } catch (e) {
      list.innerHTML = '<p class="muted">Could not load tokens: ' + (e && e.message ? e.message : e) + '</p>';
    }
  }

  function renderTokens() {
    var list = $("token-list");
    if (!state.tokens.length) {
      list.innerHTML = '<p class="muted">No tokens launched yet on this network. Launch the first one above!</p>';
      return;
    }
    list.innerHTML = "";
    state.tokens.forEach(function (t) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "token-card" + (state.selected && state.selected.address === t.address ? " selected" : "");
      var img = t.imageURI ? t.imageURI : "./assets/logo.png";
      btn.innerHTML =
        '<div class="t-head"><img class="token-img" src="' + img + '" alt="" onerror="this.src=\'./assets/logo.png\'">' +
        '<div><div class="t-name"></div><div class="t-sym"></div></div></div>' +
        '<div class="t-stats"><span>Price <strong></strong></span><span>Market cap <strong></strong></span><span>Creator <strong></strong></span></div>';
      btn.querySelector(".t-name").textContent = t.name;
      btn.querySelector(".t-sym").textContent = "$" + t.symbol;
      var stats = btn.querySelectorAll(".t-stats strong");
      stats[0].textContent = fmtPrice(t.price);
      stats[1].textContent = fmtUsd(t.mcap);
      stats[2].textContent = short(t.creator);
      btn.addEventListener("click", function () { selectToken(t); });
      list.appendChild(btn);
    });
  }

  async function selectToken(t) {
    state.selected = t;
    renderTokens();
    $("trade-empty").classList.add("hidden");
    $("trade-panel").classList.remove("hidden");
    $("tp-name").textContent = t.name;
    $("tp-symbol").textContent = "$" + t.symbol + " · " + short(t.address);
    var img = $("tp-img");
    img.src = t.imageURI || "./assets/logo.png";
    img.onerror = function () { img.src = "./assets/logo.png"; };
    $("tp-price").textContent = fmtPrice(t.price);
    $("tp-mcap").textContent = fmtUsd(t.mcap);
    $("tp-creator").textContent = short(t.creator);
    await refreshTradePanel();
  }

  async function refreshTradePanel() {
    var t = state.selected;
    if (!t) return;
    try {
      var info = await state.launchpad.getTokenInfo(t.address);
      t.price = info[4]; t.mcap = info[5]; t.sold = info[3];
      $("tp-price").textContent = fmtPrice(t.price);
      $("tp-mcap").textContent = fmtUsd(t.mcap);
      if (state.account) {
        var tok = new ethers.Contract(t.address, ERC20_ABI, state.readProvider);
        var bal = await tok.balanceOf(state.account);
        $("tp-balance").textContent = trimNum(ethers.formatEther(bal)) + " $" + t.symbol;
        $("tp-vault").textContent = fmtEth(await state.launchpad.balanceOf(state.account)) + " ETH";
      } else {
        $("tp-balance").textContent = "connect wallet";
        $("tp-vault").textContent = "—";
      }
      updateQuote();
    } catch (e) { /* keep the last shown values */ }
  }

  // ---------- bonding-curve quotes (same math as the contract) ----------
  async function getReserves(tokenAddr) {
    var info = await state.launchpad.getTokenInfo(tokenAddr);
    return { x: info[1], y: info[2] };
  }
  function buyQuote(x, y, ethIn) {
    var fee = ethIn * CREATOR_FEE_BPS / BPS;
    var net = ethIn - fee;
    var out = y * net / (x + net);
    return { out: out, fee: fee };
  }
  function sellQuote(x, y, dy) {
    var gross = x * dy / (y + dy);
    var fee = gross * CREATOR_FEE_BPS / BPS;
    return { out: gross - fee, fee: fee, gross: gross };
  }

  function updateQuote() {
    var t = state.selected;
    var q = $("tp-quote");
    if (!t) { q.textContent = "Select a token first."; return; }
    var raw = $("tp-amount").value;
    if (!raw || Number(raw) <= 0) {
      q.textContent = state.buyMode
        ? "Enter ETH to see how many $" + t.symbol + " you get."
        : "Enter $" + t.symbol + " to see how much ETH you get back.";
      return;
    }
    getReserves(t.address).then(function (r) {
      if (state.buyMode) {
        var ethIn = ethers.parseEther(raw);
        var b = buyQuote(r.x, r.y, ethIn);
        q.textContent = "You get ≈ " + trimNum(ethers.formatEther(b.out)) + " $" + t.symbol +
          " (creator fee " + fmtEth(b.fee) + " ETH).";
      } else {
        var dy = ethers.parseEther(raw);
        var s = sellQuote(r.x, r.y, dy);
        q.textContent = "You get ≈ " + fmtEth(s.out) + " ETH" +
          " (creator fee " + fmtEth(s.fee) + " ETH).";
      }
    }).catch(function () { q.textContent = "Could not fetch a quote."; });
  }
  $("tp-amount").addEventListener("input", updateQuote);
  $("bs-buy").addEventListener("click", function () {
    state.buyMode = true;
    $("bs-buy").classList.add("active"); $("bs-sell").classList.remove("active");
    $("tp-amount-label").textContent = "ETH to spend";
    $("tp-confirm").textContent = "Buy";
    updateQuote();
  });
  $("bs-sell").addEventListener("click", function () {
    state.buyMode = false;
    $("bs-sell").classList.add("active"); $("bs-buy").classList.remove("active");
    $("tp-amount-label").textContent = "Tokens to sell";
    $("tp-confirm").textContent = "Sell";
    updateQuote();
  });

  async function ensureWrite() {
    if (!state.account) { await connectWallet(); }
    if (!state.account) throw new Error("Connect your wallet first.");
    if (!state.launchpadWrite) throw new Error("Launchpad is not deployed on this network.");
    // Make sure the wallet is on the right chain.
    var provider = new ethers.BrowserProvider(window.ethereum);
    var chainId = Number((await provider.getNetwork()).chainId);
    if (chainId !== state.network.chainId) {
      await switchToNetwork();
      state.signer = await provider.getSigner();
      state.launchpadWrite = state.launchpad.connect(state.signer);
      if (state.perps) state.perpsWrite = state.perps.connect(state.signer);
    }
    return state.launchpadWrite;
  }
  function refOrZero() { return state.referrer || ZERO; }

  $("tp-confirm").addEventListener("click", async function () {
    var t = state.selected;
    if (!t) { status("Select a token first.", true); return; }
    var raw = $("tp-amount").value;
    if (!raw || Number(raw) <= 0) { status("Enter an amount first.", true); return; }
    try {
      var pad = await ensureWrite();
      var useBalance = $("tp-use-balance").checked;
      var r = await getReserves(t.address);
      var tx;
      if (state.buyMode) {
        var ethIn = ethers.parseEther(raw);
        var b = buyQuote(r.x, r.y, ethIn);
        var minOut = b.out * (BPS - SLIPPAGE_BPS) / BPS;
        status("Buying $" + t.symbol + "… confirm in your wallet.");
        tx = useBalance
          ? await pad.buyWithBalance(t.address, ethIn, minOut, refOrZero())
          : await pad.buy(t.address, minOut, refOrZero(), { value: ethIn });
      } else {
        var dy = ethers.parseEther(raw);
        var s = sellQuote(r.x, r.y, dy);
        var minEth = s.out * (BPS - SLIPPAGE_BPS) / BPS;
        // Approve the launchpad to spend the tokens first.
        var tok = new ethers.Contract(t.address, ERC20_ABI, state.signer);
        var allow = await tok.allowance(state.account, pad.target);
        if (allow < dy) {
          status("Approving $" + t.symbol + "… confirm in your wallet.");
          var atx = await tok.approve(pad.target, ethers.MaxUint256);
          await atx.wait();
        }
        status("Selling $" + t.symbol + "… confirm in your wallet.");
        tx = useBalance
          ? await pad.sellToBalance(t.address, dy, minEth, refOrZero())
          : await pad.sell(t.address, dy, minEth, refOrZero());
      }
      status("Transaction sent: " + tx.hash + " — waiting for confirmation…");
      await tx.wait();
      status("Done! Trade confirmed.");
      await loadTokens();
      await refreshTradePanel();
    } catch (e) {
      status("Trade failed: " + (e && e.message ? e.message : e), true);
    }
  });

  // ---------- create token ----------
  $("create-form").addEventListener("submit", async function (ev) {
    ev.preventDefault();
    try {
      var pad = await ensureWrite();
      var name = $("ct-name").value.trim();
      var symbol = $("ct-symbol").value.trim().toUpperCase();
      var desc = $("ct-desc").value.trim();
      var image = $("ct-image").value.trim();
      var fee = await pad.launchFee();
      status("Launching " + name + " ($" + symbol + ") for " + fmtEth(fee) + " ETH… confirm in your wallet.");
      var tx = await pad.createToken(name, symbol, desc, image, refOrZero(), { value: fee });
      status("Transaction sent: " + tx.hash + " — waiting for confirmation…");
      var receipt = await tx.wait();
      status("Token launched! Finding it in the list…");
      await loadTokens();
      var created = state.tokens.find(function (t) { return t.name === name && t.symbol === symbol; });
      if (created) selectToken(created);
      ev.target.reset();
    } catch (e) {
      status("Launch failed: " + (e && e.message ? e.message : e), true);
    }
  });

  // ---------- swap ----------
  function refreshSwapOptions() {
    var from = $("swap-from"), to = $("swap-to");
    var prevFrom = from.value, prevTo = to.value;
    from.innerHTML = ""; to.innerHTML = "";
    var ethOpt = document.createElement("option");
    ethOpt.value = "ETH"; ethOpt.textContent = "ETH";
    from.appendChild(ethOpt.cloneNode(true));
    to.appendChild(ethOpt.cloneNode(true));
    state.tokens.forEach(function (t) {
      var o1 = document.createElement("option");
      o1.value = t.address; o1.textContent = "$" + t.symbol + " — " + t.name;
      var o2 = o1.cloneNode(true);
      from.appendChild(o1); to.appendChild(o2);
    });
    if (prevFrom) from.value = prevFrom;
    if (prevTo) to.value = prevTo;
    if (to.options.length > 1 && (!prevTo || prevTo === from.value)) to.selectedIndex = 1;
    updateSwapQuote();
  }
  $("swap-from").addEventListener("change", updateSwapQuote);
  $("swap-to").addEventListener("change", updateSwapQuote);
  $("swap-amount").addEventListener("input", updateSwapQuote);
  $("swap-flip").addEventListener("click", function () {
    var f = $("swap-from"), t = $("swap-to");
    var tmp = f.value; f.value = t.value; t.value = tmp;
    updateSwapQuote();
  });

  async function updateSwapQuote() {
    var q = $("swap-quote");
    var raw = $("swap-amount").value;
    var from = $("swap-from").value, to = $("swap-to").value;
    if (!from || !to || from === to) { q.textContent = "Pick two different assets."; return; }
    if (!raw || Number(raw) <= 0) { q.textContent = "Enter an amount to see the expected output."; return; }
    if (!state.launchpad) { q.textContent = "Launchpad is not deployed on this network."; return; }
    try {
      if (from === "ETH") {
        var r = await getReserves(to);
        var b = buyQuote(r.x, r.y, ethers.parseEther(raw));
        q.textContent = "You get ≈ " + trimNum(ethers.formatEther(b.out)) + " tokens (creator fee " + fmtEth(b.fee) + " ETH).";
      } else if (to === "ETH") {
        var r2 = await getReserves(from);
        var s = sellQuote(r2.x, r2.y, ethers.parseEther(raw));
        q.textContent = "You get ≈ " + fmtEth(s.out) + " ETH (creator fee " + fmtEth(s.fee) + " ETH).";
      } else {
        var rIn = await getReserves(from);
        var s2 = sellQuote(rIn.x, rIn.y, ethers.parseEther(raw));
        var rOut = await getReserves(to);
        var b2 = buyQuote(rOut.x, rOut.y, s2.out);
        q.textContent = "You get ≈ " + trimNum(ethers.formatEther(b2.out)) + " tokens (fees on both legs, 0.03% each).";
      }
    } catch (e) { q.textContent = "Could not fetch a quote."; }
  }

  $("swap-confirm").addEventListener("click", async function () {
    var from = $("swap-from").value, to = $("swap-to").value;
    var raw = $("swap-amount").value;
    if (!from || !to || from === to) { status("Pick two different assets.", true); return; }
    if (!raw || Number(raw) <= 0) { status("Enter an amount first.", true); return; }
    try {
      var pad = await ensureWrite();
      var tx;
      if (from === "ETH") {
        var r = await getReserves(to);
        var b = buyQuote(r.x, r.y, ethers.parseEther(raw));
        var minOut = b.out * (BPS - SLIPPAGE_BPS) / BPS;
        status("Swapping ETH… confirm in your wallet.");
        tx = await pad.buy(to, minOut, refOrZero(), { value: ethers.parseEther(raw) });
      } else if (to === "ETH") {
        var dy = ethers.parseEther(raw);
        var r2 = await getReserves(from);
        var s = sellQuote(r2.x, r2.y, dy);
        var minEth = s.out * (BPS - SLIPPAGE_BPS) / BPS;
        var tok = new ethers.Contract(from, ERC20_ABI, state.signer);
        var allow = await tok.allowance(state.account, pad.target);
        if (allow < dy) {
          status("Approving tokens… confirm in your wallet.");
          var atx = await tok.approve(pad.target, ethers.MaxUint256);
          await atx.wait();
        }
        status("Swapping to ETH… confirm in your wallet.");
        tx = await pad.sell(from, dy, minEth, refOrZero());
      } else {
        var dy2 = ethers.parseEther(raw);
        var rIn = await getReserves(from);
        var s2 = sellQuote(rIn.x, rIn.y, dy2);
        var rOut = await getReserves(to);
        var b2 = buyQuote(rOut.x, rOut.y, s2.out);
        var minOut2 = b2.out * (BPS - SLIPPAGE_BPS) / BPS;
        var tok2 = new ethers.Contract(from, ERC20_ABI, state.signer);
        var allow2 = await tok2.allowance(state.account, pad.target);
        if (allow2 < dy2) {
          status("Approving tokens… confirm in your wallet.");
          var atx2 = await tok2.approve(pad.target, ethers.MaxUint256);
          await atx2.wait();
        }
        status("Swapping tokens… confirm in your wallet.");
        tx = await pad.swapTokenForToken(from, to, dy2, minOut2, refOrZero());
      }
      status("Transaction sent: " + tx.hash + " — waiting for confirmation…");
      await tx.wait();
      status("Swap done!");
      await loadTokens();
    } catch (e) {
      status("Swap failed: " + (e && e.message ? e.message : e), true);
    }
  });

  // ---------- vault ----------
  $("vault-deposit").addEventListener("click", async function () {
    var raw = $("vault-amount").value;
    if (!raw || Number(raw) <= 0) { status("Enter an amount first.", true); return; }
    try {
      var pad = await ensureWrite();
      var tx = await pad.deposit({ value: ethers.parseEther(raw) });
      status("Deposit sent: " + tx.hash);
      await tx.wait();
      status("Deposited " + raw + " ETH to your on-platform balance.");
      await loadProfile();
    } catch (e) { status("Deposit failed: " + (e && e.message ? e.message : e), true); }
  });
  $("vault-withdraw").addEventListener("click", async function () {
    var raw = $("vault-amount").value;
    if (!raw || Number(raw) <= 0) { status("Enter an amount first.", true); return; }
    try {
      var pad = await ensureWrite();
      var tx = await pad.withdraw(ethers.parseEther(raw));
      status("Withdrawal sent: " + tx.hash);
      await tx.wait();
      status("Withdrew " + raw + " ETH to your wallet.");
      await loadProfile();
    } catch (e) { status("Withdraw failed: " + (e && e.message ? e.message : e), true); }
  });
  $("vault-claim-btn").addEventListener("click", async function () {
    try {
      var pad = await ensureWrite();
      var tx = await pad.claimFees();
      await tx.wait();
      status("Pending fees claimed.");
      await loadProfile();
    } catch (e) { status("Claim failed: " + (e && e.message ? e.message : e), true); }
  });

  // ---------- rewards ----------
  async function loadRewards() {
    if (!state.account || !state.launchpad) {
      $("rewards-points").textContent = "—";
      return;
    }
    try {
      $("rewards-points").textContent = String(await state.launchpad.pointsOf(state.account));
      var dep = state.deployments[String(state.network.chainId)];
      var fromBlock = (dep && dep.deployedBlock) || 0;
      var events = await state.launchpad.queryFilter(
        state.launchpad.filters.PointsEarned(state.account), fromBlock
      );
      var box = $("rewards-history");
      if (!events.length) { box.innerHTML = '<p class="muted">No points yet — launch a token or make a trade.</p>'; return; }
      box.innerHTML = "";
      events.slice(-10).reverse().forEach(function (ev) {
        var div = document.createElement("div");
        div.className = "profile-row";
        div.innerHTML = "<span></span><strong></strong>";
        div.querySelector("span").textContent = ev.args.action;
        div.querySelector("strong").textContent = "+" + String(ev.args.amount) + " pts";
        box.appendChild(div);
      });
    } catch (e) { /* keep placeholders */ }
  }

  // ---------- referrals ----------
  async function loadReferrals() {
    var link = $("ref-link");
    if (!state.account) {
      link.value = "";
      link.placeholder = "Connect your wallet to get your link";
      return;
    }
    var url = window.location.origin + window.location.pathname + "?ref=" + state.account;
    link.value = url;
    if (!state.launchpad) return;
    try {
      var p = await state.launchpad.getProfile(state.account);
      $("ref-count").textContent = String(p[1]);
      $("ref-earned").textContent = fmtEth(p[2]);
      $("ref-my").textContent = p[0] === ZERO ? "none" : short(p[0]);
    } catch (e) { /* keep placeholders */ }
  }
  $("ref-copy").addEventListener("click", async function () {
    var link = $("ref-link");
    if (!link.value) { status("Connect your wallet first.", true); return; }
    try { await navigator.clipboard.writeText(link.value); status("Referral link copied."); }
    catch (e) { link.select(); status("Copy the link from the box above.", true); }
  });

  // ---------- profile ----------
  async function loadProfile() {
    if (!state.account) {
      $("pf-address").textContent = "Not connected";
      return;
    }
    $("pf-address").textContent = state.account;
    if (!state.launchpad) return;
    try {
      var p = await state.launchpad.getProfile(state.account);
      $("pf-tokens").textContent = String(p[5]);
      $("pf-trades").textContent = String(p[6]);
      $("pf-points").textContent = String(p[3]);
      $("pf-balance").textContent = fmtEth(p[4]) + " ETH";
      var pending = await state.launchpad.pendingFees(state.account);
      $("vault-claim").classList.toggle("hidden", pending === 0n);
    } catch (e) { /* keep placeholders */ }
    // Email (stored on this device only).
    var saved = localStorage.getItem("kakya-email-" + state.account.toLowerCase());
    if (saved) $("pf-email").value = saved;
  }
  $("pf-sign").addEventListener("click", async function () {
    if (!state.account) { await connectWallet(); return; }
    try {
      var msg = "Sign in to Kakya Trade — I own this wallet: " + state.account;
      var sig = await state.signer.signMessage(msg);
      sessionStorage.setItem("kakya-signed-" + state.account.toLowerCase(), sig);
      $("pf-signed").textContent = "Signed in ✓ (signature stored for this session)";
      status("Signed in — ownership proved by signature.");
    } catch (e) { status("Signing failed: " + (e && e.message ? e.message : e), true); }
  });
  $("pf-email-save").addEventListener("click", function () {
    var email = $("pf-email").value.trim();
    if (!email || email.indexOf("@") === -1) { $("pf-email-status").textContent = "Enter a valid email."; return; }
    if (!state.account) { $("pf-email-status").textContent = "Connect your wallet first."; return; }
    localStorage.setItem("kakya-email-" + state.account.toLowerCase(), email);
    $("pf-email-status").textContent = "Saved on this device. No verification email is sent (that needs a backend).";
  });
  $("tw-connect").addEventListener("click", function () {
    if (window.KakyaTwitter) window.KakyaTwitter.connect($("tw-status"));
    else $("tw-status").textContent = "Twitter connect is not available (twitter.js did not load).";
  });

  // ---------- perps ----------
  async function loadPerps() {
    var banner = $("perps-banner");
    if (!state.perps) {
      $("perp-price").textContent = "—";
      $("perp-pool").textContent = "—";
      $("perp-positions").innerHTML = '<p class="muted">Perps are not deployed on this network. They run on the local test node only, with a mock price feed.</p>';
      return;
    }
    try {
      var pr = await state.perps.getPrice();
      $("perp-price").textContent = "$" + (Number(pr[0]) / 1e8).toLocaleString("en-US");
      $("perp-pool").textContent = fmtEth(await state.perps.poolBalance()) + " ETH";
      banner.innerHTML = "<strong>TEST MODE — mock price feed.</strong> This perps deployment uses a mock oracle (local testing only). " +
        "Do not trade real money here. Live perps need a verified oracle on Ink mainnet (see the Trade tab note).";
      if (!state.account) {
        $("perp-positions").innerHTML = '<p class="muted">Connect your wallet to see positions.</p>';
        return;
      }
      var ids = await state.perps.getTraderPositions(state.account);
      var box = $("perp-positions");
      if (!ids.length) { box.innerHTML = '<p class="muted">No positions yet.</p>'; return; }
      box.innerHTML = "";
      for (var i = 0; i < ids.length; i++) {
        var pos = await state.perps.positions(ids[i]);
        if (!pos[6]) continue;
        var pnl = await state.perps.getPositionPnl(ids[i]);
        var liq = await state.perps.isLiquidatable(ids[i]);
        var div = document.createElement("div");
        div.className = "profile-row";
        div.innerHTML = "<span></span><strong></strong>";
        div.querySelector("span").textContent =
          "#" + String(ids[i]) + " " + (pos[1] ? "LONG" : "SHORT") + " · " + fmtUsd(pos[3]) +
          " · entry $" + (Number(pos[4]) / 1e8).toLocaleString("en-US") +
          " · PnL " + (pnl >= 0n ? "+" : "") + fmtUsd(pnl < 0n ? -pnl : pnl) +
          (liq ? " · ⚠ LIQUIDATABLE" : "");
        var closeBtn = document.createElement("button");
        closeBtn.type = "button"; closeBtn.className = "btn btn-ghost"; closeBtn.textContent = "Close";
        (function (id) {
          closeBtn.addEventListener("click", async function () {
            try {
              var tx = await state.perpsWrite.closePosition(id);
              status("Closing position… " + tx.hash);
              await tx.wait();
              status("Position closed.");
              await loadPerps();
            } catch (e) { status("Close failed: " + (e && e.message ? e.message : e), true); }
          });
        })(ids[i]);
        div.appendChild(closeBtn);
        box.appendChild(div);
      }
    } catch (e) {
      $("perp-positions").innerHTML = '<p class="muted">Could not load perps: ' + (e && e.message ? e.message : e) + '</p>';
    }
  }
  $("perp-long").addEventListener("click", function () {
    state.perpLong = true;
    $("perp-long").classList.add("active"); $("perp-short").classList.remove("active");
    updatePerpQuote();
  });
  $("perp-short").addEventListener("click", function () {
    state.perpLong = false;
    $("perp-short").classList.add("active"); $("perp-long").classList.remove("active");
    updatePerpQuote();
  });
  $("perp-collateral").addEventListener("input", updatePerpQuote);
  $("perp-size").addEventListener("input", updatePerpQuote);
  async function updatePerpQuote() {
    var q = $("perp-quote");
    var col = $("perp-collateral").value, size = $("perp-size").value;
    if (!col || !size || Number(col) <= 0 || Number(size) <= 0) {
      q.textContent = "Enter collateral and size to see your leverage.";
      return;
    }
    if (!state.perps) { q.textContent = "Perps are not deployed on this network."; return; }
    try {
      var pr = await state.perps.getPrice();
      var price = Number(pr[0]) / 1e8;
      var lev = Number(size) / (Number(col) * price);
      q.textContent = "Leverage ≈ " + lev.toFixed(2) + "x (max 5x) at $" + price.toLocaleString("en-US") + " per ETH." +
        (lev > 5 ? " Too much leverage — reduce the size or add collateral." : "");
    } catch (e) { q.textContent = "Could not fetch the price."; }
  }
  $("perp-open").addEventListener("click", async function () {
    var col = $("perp-collateral").value, size = $("perp-size").value;
    if (!col || !size || Number(col) <= 0 || Number(size) <= 0) { status("Enter collateral and size.", true); return; }
    if (!state.perpsWrite) {
      status("Perps are not deployed on this network. They run on the local test node only.", true);
      return;
    }
    try {
      status("Opening " + (state.perpLong ? "LONG" : "SHORT") + " position… confirm in your wallet.");
      var tx = await state.perpsWrite.openPosition(
        state.perpLong,
        ethers.parseUnits(String(size), 18),
        { value: ethers.parseEther(String(col)) }
      );
      status("Transaction sent: " + tx.hash);
      await tx.wait();
      status("Position opened!");
      await loadPerps();
    } catch (e) { status("Open failed: " + (e && e.message ? e.message : e), true); }
  });

  // ---------- init ----------
  async function init() {
    // Referral link (?ref=0x...).
    var params = new URLSearchParams(window.location.search);
    var ref = params.get("ref");
    if (ref && /^0x[0-9a-fA-F]{40}$/.test(ref)) state.referrer = ref;
    // Twitter OAuth callback (see twitter.js).
    if (window.KakyaTwitter) window.KakyaTwitter.handleCallback($("tw-status"));
    try {
      var res = await fetch("./deployments.json");
      state.deployments = await res.json();
    } catch (e) { state.deployments = {}; }
    // ?network=anvil|ink|ink-sepolia — lets a developer test against a local node.
    var netParam = params.get("network");
    var startNet = (netParam === "anvil" || netParam === "ink-sepolia") ? netParam : "ink";
    setNetwork(startNet);
    // If MetaMask is already connected, pick it up quietly.
    if (window.ethereum) {
      try {
        var provider = new ethers.BrowserProvider(window.ethereum);
        var accounts = await provider.send("eth_accounts", []);
        if (accounts && accounts.length) {
          state.signer = await provider.getSigner();
          state.account = accounts[0];
          $("connect-btn").classList.add("hidden");
          var badge = $("wallet-badge");
          badge.textContent = short(state.account);
          badge.classList.remove("hidden");
          initContracts();
          loadProfile(); loadRewards(); loadReferrals();
        }
        window.ethereum.on("accountsChanged", function () { window.location.reload(); });
        window.ethereum.on("chainChanged", function () { window.location.reload(); });
      } catch (e) { /* stay read-only */ }
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
