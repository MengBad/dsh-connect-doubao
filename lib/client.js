window.__ModuleLoader__.load({
	id: "dsh-connect-doubao",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/client/contract.ts
		const DOUBAO_PROVIDER = "doubao";
		const DOUBAO_PROVIDER_DISPLAY_NAME = "Doubao";
		const DOUBAO_SETTINGS_NS = "dsh-connect-doubao";
		const DOUBAO_USAGE_PATH = "/plugins/dsh-connect-doubao/usage";
		const DOUBAO_ACCOUNTS_REFRESH_PATH = "/plugins/dsh-connect-doubao/accounts/refresh";
		const DOUBAO_MODELS_REFRESH_PATH = "/plugins/dsh-connect-doubao/models/refresh";
		const DOUBAO_MULTIPLIERS_REFRESH_PATH = "/plugins/dsh-connect-doubao/models/multipliers";
		const DOUBAO_PROBE_PATH = "/plugins/dsh-connect-doubao/probe";
		const DOUBAO_TPS_PATH = "/plugins/dsh-connect-doubao/tps";
		const DOUBAO_POOL_PATH = "/plugins/dsh-connect-doubao/pool";
		const DOUBAO_SAVE_PATH = "/plugins/dsh-connect-doubao/__save";
		const DOUBAO_OAUTH_PATH = "/plugins/dsh-connect-doubao/oauth";
		const DOUBAO_TRANSFER_PATH = "/plugins/dsh-connect-doubao/transfer";
		const DOUBAO_CHECKIN_LAUNCH_PATH = "/plugins/dsh-connect-doubao/checkin/launch";
		const DOUBAO_VERIFY_OPEN_PATH = "/plugins/dsh-connect-doubao/verify/open";
		const DOUBAO_AUTH_COOKIE_PATH = "/plugins/dsh-connect-doubao/auth/cookie";
		// src/client/request-url.ts
		/**
		* Browser-side request path resolver.
		*
		* Plugin routes are registered on the host webserver as absolute paths such as
		* `/plugins/dsh-connect-doubao/usage`. A reverse proxy can mount DSH under a
		* sub-path (`/app/dsh/`); resolving the logical path relatively against
		* `document.baseURI` preserves that prefix without changing origin.
		*/
		function defaultBase() {
			return globalThis.document?.baseURI;
		}
		/**
		* Resolve a plugin-relative request path against the page base URL and return
		* only `pathname + search`. Node/no-document environments return the logical
		* path unchanged.
		*/
		function resolveRequestUrl(logical, base = defaultBase()) {
			if (base === void 0) return logical;
			try {
				const url = new URL(logical.replace(/^\/+/u, ""), base);
				return `${url.pathname}${url.search}`;
			} catch {
				return logical;
			}
		}
		function mergeHeaders(method, init) {
			const supplied = init?.headers;
			if (method.toUpperCase() === "POST") {
				const writeHeaders = {
					"x-dsh-doubao-write": "1",
					"content-type": "application/json"
				};
				if (supplied instanceof Headers) {
					for (const [key, value] of supplied.entries()) writeHeaders[key] = value;
					return writeHeaders;
				}
				if (Array.isArray(supplied)) {
					for (const [key, value] of supplied) writeHeaders[key] = value;
					return writeHeaders;
				}
				if (supplied && typeof supplied === "object") return {
					...writeHeaders,
					...supplied
				};
				return writeHeaders;
			}
			return supplied;
		}
		/** Wrap resolveRequestUrl with same-origin credentials and POST write headers. */
		async function fetchDoubaoJson(path, init = {}) {
			const method = typeof init.method === "string" ? init.method : "GET";
			const response = await fetch(resolveRequestUrl(path), {
				...init,
				method,
				credentials: "same-origin",
				headers: mergeHeaders(method, init)
			});
			if (!response.ok) throw new Error(`Doubao request failed: ${response.status}`);
			return await response.json();
		}
		// src/client/icon.tsx
		const STORAGE_KEY = "dsh-connect-doubao:icon-style";
		const listeners = /* @__PURE__ */ new Set();
		function readStyle() {
			try {
				return globalThis.localStorage?.getItem(STORAGE_KEY) === "claude" ? "claude" : "original";
			} catch {
				return "original";
			}
		}
		function subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		}
		/** Change the cross-slot icon skin and notify every mounted icon. */
		function setPluginIconStyle(style) {
			try {
				globalThis.localStorage?.setItem(STORAGE_KEY, style);
			} catch {}
			for (const listener of [...listeners]) listener();
		}
		/** Live skin value for settings, sidebar and header icons. */
		function usePluginIconStyle() {
			return (0, react.useSyncExternalStore)(subscribe, readStyle, () => "original");
		}
		/** Doubao mark with a branded original form and a currentColor minimal form. */
		function PluginIcon({ size = 16, className, style, active = true }) {
			const skin = usePluginIconStyle();
			const common = {
				width: size,
				height: size,
				viewBox: "0 0 32 32",
				className,
				style: {
					display: "block",
					opacity: active ? 1 : .75,
					...style
				},
				"aria-hidden": true
			};
			if (skin === "claude") return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				...common,
				fill: "none",
				stroke: "currentColor",
				strokeWidth: "2.4",
				strokeLinecap: "round",
				strokeLinejoin: "round",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M16 4c6 0 11 4 11 9 0 2-1 3.4-2.5 4.5C25 23 21 27 16 28c-5-1-9-5-8.5-10.5C6 16.4 5 15 5 13c0-5 5-9 11-9Z" }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M12 14c1.4-2 3-3 4-3s2.6 1 4 3" }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", { d: "M16 24c-2-1.6-3-3.5-3-5.5M16 24c2-1.6 3-3.5 3-5.5" })
				]
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("svg", {
				...common,
				fill: "none",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("defs", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("linearGradient", {
						id: "dsm-doubao-icon-gradient",
						x1: "3",
						y1: "3",
						x2: "29",
						y2: "29",
						gradientUnits: "userSpaceOnUse",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("stop", { stopColor: "#6C5CE7" }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("stop", {
								offset: "0.55",
								stopColor: "#3A7BFF"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("stop", {
								offset: "1",
								stopColor: "#22D3EE"
							})
						]
					}) }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "16",
						cy: "16",
						r: "13",
						fill: "url(#dsm-doubao-icon-gradient)"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
						d: "M11 19c0-4.4 3.2-8 7.6-8 2.4 0 4.4 1.5 5.4 3.7-1.2-1-2.7-1.6-4.4-1.6-3.7 0-6.4 2.9-6.4 6.5 0 .5 0 .9.1 1.3A7.7 7.7 0 0 1 11 19Z",
						fill: "#fff"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("circle", {
						cx: "12.4",
						cy: "12.5",
						r: "2",
						fill: "#fff",
						opacity: "0.9"
					})
				]
			});
		}
		// src/client/styles.ts
		/** Scoped client styles. One singleton <style> tag, host theme variables only. */
		const STYLE_ID = "dsm-doubao-styles";
		const CSS = `
.dsm-doubao-root{--dsm-doubao-gap:10px;display:flex;flex-direction:column;gap:var(--dsm-doubao-gap);color:var(--dsw-alias-label-primary, inherit)}
.dsm-doubao-header{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.dsm-doubao-title{font-size:16px;font-weight:650;display:flex;align-items:center;gap:8px}
.dsm-doubao-desc,.dsm-doubao-hint{margin:0;color:var(--dsw-alias-label-tertiary, #999);font-size:12px}
.dsm-doubao-spacer{flex:1}
.dsm-doubao-btn,button.dsm-doubao-pill{border:1px solid var(--dsw-alias-border-l2, #3a3d45);background:var(--dsw-alias-bg-layer-3, #2a2c33);color:var(--dsw-alias-label-primary, #e6e6e6);border-radius:6px;padding:5px 10px;font-size:12px;cursor:pointer}
.dsm-doubao-btn:hover:not(:disabled),button.dsm-doubao-pill:hover:not(:disabled),.dsm-doubao-btn-active{background:var(--dsw-alias-bg-layer-2, #232529);color:var(--dsw-alias-label-primary, #e6e6e6);border-color:var(--dsw-alias-brand-primary, #5686fe)}
.dsm-doubao-btn:disabled,button.dsm-doubao-pill:disabled{background:var(--dsw-alias-bg-layer-3, #2a2c33);color:var(--dsw-alias-label-primary, #e6e6e6);opacity:.8;cursor:not-allowed;border-style:dashed}
.dsm-doubao-btn-compact{padding:4px 7px;font-size:11px;border-color:var(--dsw-alias-brand-primary, #5686fe);color:var(--dsw-alias-brand-primary, #5686fe)}
.dsm-doubao-table th,.dsm-doubao-row,.dsm-doubao-quota{background:var(--dsw-alias-bg-layer-1, #17181b);color:var(--dsw-alias-label-primary, #e6e6e6)}
.dsm-doubao-tabs{display:flex;gap:6px;border-bottom:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.24));flex-wrap:wrap}
.dsm-doubao-tab{border:0;background:transparent;color:inherit;padding:8px 12px;cursor:pointer;border-bottom:2px solid transparent;font-size:13px}
.dsm-doubao-tab-active{border-bottom-color:var(--dsw-alias-brand-primary, #5686fe);font-weight:600}
.dsm-doubao-panel{padding-top:10px}
.dsm-doubao-quota{display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2, #3a3d45);border-radius:6px;font-size:12px}
.dsm-doubao-pill{display:inline-flex;align-items:center;gap:4px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2, #3a3d45);padding:2px 8px;font-size:11px;white-space:nowrap}
.dsm-doubao-pill-warn{border-color:#eab308;color:#eab308}
.dsm-doubao-list{display:flex;flex-direction:column;gap:6px}
.dsm-doubao-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;overflow:hidden;border:1px solid var(--dsw-alias-border-l2, #3a3d45);border-radius:6px;padding:7px 8px}
.dsm-doubao-row-active{border-color:var(--dsw-alias-brand-primary, #5686fe)}
.dsm-doubao-row-main{display:flex;flex-direction:column;gap:2px;min-width:0;overflow:hidden;flex:1 1 0}
.dsm-doubao-row-title{display:block;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
.dsm-doubao-row-main .dsm-doubao-hint{display:flex;flex-wrap:wrap;gap:4px;min-width:0;overflow:hidden}
.dsm-doubao-row-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;flex:0 0 auto}
.dsm-doubao-quota-windows{display:flex;gap:6px;flex-wrap:wrap;width:100%}
.dsm-doubao-tag{font-size:10px;opacity:.75;border:1px solid var(--dsw-alias-border-l2, #3a3d45);border-radius:4px;padding:1px 5px}
.dsm-doubao-field{display:flex;gap:8px 16px;flex-wrap:wrap;align-items:center;font-size:12px}
.dsm-doubao-field label{display:inline-flex;align-items:center;gap:8px;max-width:100%}
.dsm-doubao-root input[type="number"]{width:96px;box-sizing:border-box}
.dsm-doubao-root input[type="checkbox"]{margin:0;accent-color:var(--dsw-alias-brand-primary, #5686fe)}
.dsm-doubao-root :is(input:not([type="checkbox"]),select,option){min-width:0;max-width:100%;border:1px solid var(--dsw-alias-border-l2, #3a3d45);background:var(--dsw-alias-bg-layer-3, #2a2c33);color:var(--dsw-alias-label-primary, #e6e6e6);border-radius:5px;padding:4px 6px}
.dsm-doubao-table{width:100%;border-collapse:collapse;font-size:12px}
.dsm-doubao-table th,.dsm-doubao-table td{border-bottom:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.24));padding:6px;text-align:left;vertical-align:middle}
.dsm-doubao-section{background:var(--dsw-alias-bg-layer-2, #232529);color:var(--dsw-alias-label-primary, #e6e6e6);display:flex;flex-direction:column;gap:8px;border:1px solid var(--dsw-alias-border-l2, #3a3d45);border-radius:6px;padding:10px}
.dsm-doubao-section h4{margin:0 0 4px;font-size:13px}
.dsm-doubao-section-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px}
.dsm-doubao-popover{position:relative}
.dsm-doubao-popover-card{position:absolute;z-index:20;right:0;top:calc(100% + 6px);min-width:260px;max-width:360px;border:1px solid var(--dsw-alias-border-l2, #3a3d45);background:var(--dsw-alias-bg-layer-2, #232529);color:var(--dsw-alias-label-primary, #e6e6e6);border-radius:8px;padding:10px;box-shadow:0 8px 24px rgba(0,0,0,.18)}
.dsm-doubao-window{display:flex;justify-content:space-between;gap:10px;padding:4px 0;font-size:12px;border-bottom:1px solid var(--dsw-alias-border-l1, rgba(127,127,127,.24))}
.dsm-doubao-oauth{display:flex;flex-direction:column;gap:8px;align-items:flex-start}
.dsm-doubao-err{color:#ef4444;font-size:12px}
.dsm-doubao-nav-icon,.dsm-doubao-panel-icon{display:block}
.dsm-doubao-model-label{display:inline-flex;align-items:center;gap:4px}
.dsm-doubao-model-rate{opacity:.8;font-size:.9em}
.dsm-doubao-turn{padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2, #3a3d45);font-size:11px}
@media (max-width:640px){.dsm-doubao-header{gap:6px}.dsm-doubao-tabs{gap:2px}.dsm-doubao-tab{padding:7px 8px}}
`;
		/** Inject the scoped stylesheet once, no matter how many slots mount. */
		function ensureStyles() {
			if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
			const style = document.createElement("style");
			style.id = STYLE_ID;
			style.textContent = CSS;
			document.head.appendChild(style);
		}
		// src/client/AccountPool.tsx
		function unwrap$3(value) {
			let current = value;
			for (let i = 0; i < 8 && current && typeof current === "object" && typeof current.get === "function"; i += 1) current = current.get();
			return current;
		}
		function scopeConfig(scope) {
			const value = unwrap$3(scope?.getSnapshot().value);
			return value && typeof value === "object" ? value : {};
		}
		function writeConfig(scope, field, value) {
			scope?.set(field, value);
		}
		function countdownLabel(ms, t) {
			if (ms === void 0) return "-";
			const left = Math.max(0, ms - Date.now());
			if (left === 0) return t("accounts.oauthExpired");
			return `${Math.ceil(left / 1e3)}s`;
		}
		/** Account title: prefer the live nickname; otherwise a short, readable id. */
		function accountTitle(account) {
			const nickname = typeof account.nickname === "string" ? account.nickname.trim() : "";
			if (nickname !== "") return nickname;
			const raw = (account.uid || account.accountId || "").trim();
			if (raw === "") return "-";
			return raw.length > 12 ? `${raw.slice(0, 12)}…` : raw;
		}
		/** Human-readable expiry for the account row / diagnostics (absolute date-time). */
		function formatExpiry(ms) {
			if (ms === void 0 || !Number.isFinite(ms) || ms <= 0) return "-";
			const d = new Date(ms);
			const pad = (n) => String(n).padStart(2, "0");
			return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
		}
		/**
		* Compact, strictly user-triggered「过验证」button for one account row.
		* Kept as its own component so it is renderable in isolation (and testable
		* without the pool's useEffect-driven fetch) while sharing the row styling.
		*/
		function VerifyAccountButton({ t, accountId }) {
			const [status, setStatus] = (0, react.useState)("");
			const openVerify = async () => {
				setStatus(t("accounts.verifyBusy"));
				try {
					const result = await fetchDoubaoJson(DOUBAO_VERIFY_OPEN_PATH, {
						method: "POST",
						body: JSON.stringify({ accountId })
					});
					setStatus(result?.opened ? t("accounts.verifyOk") : result?.reason ?? t("accounts.verifyBusy"));
				} catch (e) {
					setStatus(e instanceof Error ? e.message : String(e));
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
				type: "button",
				className: "dsm-doubao-btn dsm-doubao-btn-compact",
				disabled: status === t("accounts.verifyBusy"),
				title: t("accounts.verify"),
				onClick: () => {
					openVerify();
				},
				children: t("accounts.verify")
			}), status && status !== t("accounts.verifyBusy") ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "dsm-doubao-hint",
				role: "status",
				children: status
			}) : null] });
		}
		/** Scan-to-sign-in panel driven by POST /oauth start/poll. */
		function OAuthSignIn({ t, onDone }) {
			const [loginId, setLoginId] = (0, react.useState)("");
			const [url, setUrl] = (0, react.useState)("");
			const [status, setStatus] = (0, react.useState)("");
			const [busy, setBusy] = (0, react.useState)(false);
			const [started, setStarted] = (0, react.useState)(false);
			const [deadline, setDeadline] = (0, react.useState)();
			const cancelled = (0, react.useRef)(false);
			const onDoneRef = (0, react.useRef)(onDone);
			onDoneRef.current = onDone;
			const timerRef = (0, react.useRef)(void 0);
			(0, react.useEffect)(() => {
				cancelled.current = false;
				return () => {
					cancelled.current = true;
				};
			}, []);
			(0, react.useEffect)(() => {
				if (!loginId || !deadline) return;
				let active = true;
				cancelled.current = false;
				const poll = async () => {
					if (!active || cancelled.current) return;
					try {
						const body = await fetchDoubaoJson(`${DOUBAO_OAUTH_PATH}?action=poll`, {
							method: "POST",
							body: JSON.stringify({ loginId })
						});
						if (!active || cancelled.current) return;
						if (body?.done || body?.status === "done" || body?.status === "expired" || body?.signedIn === true) {
							setLoginId("");
							setDeadline(void 0);
							setUrl("");
							setStarted(false);
							if (body?.error || body?.status === "expired") {
								setStatus(body?.error ?? t("accounts.oauthExpired"));
								return;
							}
							setStatus(t("accounts.oauthDone"));
							await onDoneRef.current?.();
							return;
						}
					} catch (error) {
						if (!active || cancelled.current) return;
						setStatus(error instanceof Error ? error.message : String(error));
						return;
					}
					timerRef.current = setTimeout(() => {
						poll();
					}, 1200);
				};
				timerRef.current = setTimeout(() => {
					poll();
				}, 1200);
				return () => {
					active = false;
					if (timerRef.current) clearTimeout(timerRef.current);
				};
			}, [
				loginId,
				deadline,
				t
			]);
			const start = async () => {
				cancelled.current = false;
				setBusy(true);
				setStarted(false);
				setUrl("");
				setStatus("");
				try {
					const body = await fetchDoubaoJson(`${DOUBAO_OAUTH_PATH}?action=start`, {
						method: "POST",
						body: "{}"
					});
					const id = String(body?.loginId ?? body?.id ?? "");
					setLoginId(id);
					setUrl(body?.verificationUri ?? body?.url ?? "");
					setDeadline(Date.now() + (body?.expiresInMs ?? (body?.expiresIn ?? 180) * 1e3));
					setStarted(!!id);
					setStatus(id ? t("accounts.oauthGuide") : body?.error ?? t("accounts.oauthExpired"));
				} catch (error) {
					setStatus(error instanceof Error ? error.message : String(error));
				} finally {
					setBusy(false);
				}
			};
			const cancel = () => {
				cancelled.current = true;
				setUrl("");
				setBusy(true);
				setStarted(false);
				fetchDoubaoJson(`${DOUBAO_OAUTH_PATH}?action=cancel`, {
					method: "POST",
					body: JSON.stringify({ loginId })
				}).catch((e) => setStatus(String(e))).finally(() => setBusy(false));
				setLoginId("");
				setDeadline(void 0);
				setStatus(t("accounts.oauthCancelled"));
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsm-doubao-oauth",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "dsm-doubao-btn",
						disabled: busy || !!loginId,
						onClick: start,
						children: t("accounts.oauthStart")
					}),
					loginId ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "dsm-doubao-btn",
						onClick: cancel,
						children: t("accounts.oauthCancel")
					}) : null,
					started ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dsm-doubao-hint",
						children: t("accounts.oauthWaiting")
					}) : null,
					deadline ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dsm-doubao-hint",
						children: countdownLabel(deadline, t)
					}) : null,
					status ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dsm-doubao-hint",
						children: status
					}) : null,
					url ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dsm-doubao-hint",
						children: t("accounts.oauthBrowserOnly")
					}) : null
				]
			});
		}
		/**
		* Compact, collapsible「粘贴 Cookie 导入」panel, placed right below the QR
		* sign-in. The pasted header lives only in the uncontrolled password input's
		* DOM value: it is never stored in React state, rendered back or logged.
		*/
		function CookieImport({ t, onDone }) {
			const inputRef = (0, react.useRef)(null);
			const [busy, setBusy] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)("");
			const [status, setStatus] = (0, react.useState)("");
			const importCookie = async () => {
				if (busy) return;
				const raw = inputRef.current?.value ?? "";
				if (raw.trim() === "") {
					setStatus("");
					setError(t("accounts.cookieImportEmpty"));
					return;
				}
				setBusy(true);
				setError("");
				setStatus("");
				try {
					const response = await fetch(resolveRequestUrl(DOUBAO_AUTH_COOKIE_PATH), {
						method: "POST",
						headers: {
							"x-dsh-doubao-write": "1",
							"content-type": "application/json"
						},
						body: JSON.stringify({ cookie: raw }),
						credentials: "same-origin"
					});
					let payload;
					try {
						payload = await response.json();
					} catch {
						payload = void 0;
					}
					if (!response.ok || payload?.ok !== true) {
						const fallback = `${t("accounts.cookieImportFailed")}（HTTP ${response.status}）`;
						setError(typeof payload?.error === "string" && payload.error !== "" ? payload.error : fallback);
						return;
					}
					if (inputRef.current) inputRef.current.value = "";
					setStatus(t("accounts.cookieImportOk"));
					await onDone?.();
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", {
				className: "dsm-doubao-cookie-import",
				style: {
					border: "1px solid var(--dsw-alias-border-l2, #3a3d45)",
					borderRadius: 6,
					padding: "6px 8px",
					background: "var(--dsw-alias-bg-layer-1, #17181b)"
				},
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", {
					style: {
						cursor: "pointer",
						fontSize: 12,
						fontWeight: 600,
						color: "var(--dsw-alias-label-primary, #e6e6e6)"
					},
					children: t("accounts.cookieLogin")
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					style: {
						display: "flex",
						flexDirection: "column",
						gap: 6,
						marginTop: 6
					},
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
							ref: inputRef,
							type: "password",
							name: "doubao-cookie-header",
							"aria-label": t("accounts.cookieLogin"),
							placeholder: t("accounts.cookiePlaceholder"),
							autoComplete: "off",
							autoCapitalize: "off",
							spellCheck: false,
							style: {
								width: "100%",
								boxSizing: "border-box"
							}
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dsm-doubao-hint",
							children: t("accounts.cookiePrivacy")
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "dsm-doubao-row-actions",
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => {
									importCookie();
								},
								children: busy ? t("accounts.cookieImporting") : t("accounts.cookieImport")
							})
						}),
						error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dsm-doubao-err",
							role: "alert",
							children: error
						}) : null,
						status ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dsm-doubao-hint",
							role: "status",
							children: status
						}) : null
					]
				})]
			});
		}
		/** Export / masked-preview / import accounts via POST /transfer. */
		function AccountTransfer({ t, onDone }) {
			const [preview, setPreview] = (0, react.useState)();
			const [bundle, setBundle] = (0, react.useState)();
			const [confirming, setConfirming] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)("");
			const exportAccounts = async () => {
				setError("");
				let objectUrl;
				try {
					const response = await fetch(resolveRequestUrl(`${DOUBAO_TRANSFER_PATH}?action=export`), {
						method: "POST",
						headers: {
							"x-dsh-doubao-write": "1",
							"content-type": "application/json"
						},
						body: "{}",
						credentials: "same-origin"
					});
					if (!response.ok) throw new Error(`Doubao request failed: ${response.status}`);
					const blob = new Blob([await response.text()], { type: "application/json" });
					const link = document.createElement("a");
					objectUrl = URL.createObjectURL(blob);
					link.href = objectUrl;
					link.download = "doubao-accounts.json";
					link.click();
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				} finally {
					if (objectUrl) URL.revokeObjectURL(objectUrl);
				}
			};
			const onFile = async (event) => {
				const file = event.target.files?.[0];
				if (!file) return;
				setError("");
				try {
					const payload = await file.text();
					const parsed = JSON.parse(payload);
					const result = await fetchDoubaoJson(`${DOUBAO_TRANSFER_PATH}?action=preview`, {
						method: "POST",
						body: JSON.stringify(parsed)
					});
					setBundle(parsed);
					setPreview(result);
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				}
			};
			const confirmImport = async (records) => {
				if (confirming || bundle === void 0) return;
				setConfirming(true);
				setError("");
				try {
					await fetchDoubaoJson(`${DOUBAO_TRANSFER_PATH}?action=import`, {
						method: "POST",
						body: JSON.stringify(bundle)
					});
					setPreview(void 0);
					setBundle(void 0);
					onDone?.();
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				} finally {
					setConfirming(false);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsm-doubao-section",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("accounts.import") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsm-doubao-row-actions",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dsm-doubao-btn",
							onClick: exportAccounts,
							children: t("accounts.export")
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dsm-doubao-btn",
							children: [t("accounts.import"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "file",
								accept: "application/json",
								hidden: true,
								onChange: onFile
							})]
						})]
					}),
					Array.isArray(preview) ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("accounts.importPreview") }),
						preview.map((record, i) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
							className: "dsm-doubao-hint",
							children: [
								record?.accountId,
								" · ",
								t("accounts.cookieCount"),
								" ",
								record?.cookieCount ?? 0
							]
						}, `${record?.accountId ?? "account"}-${i}`)),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dsm-doubao-row-actions",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: confirming,
								onClick: () => {
									confirmImport(preview);
								},
								children: t("accounts.importConfirm")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								onClick: () => {
									setPreview(void 0);
									setBundle(void 0);
								},
								children: t("accounts.importCancel")
							})]
						})
					] }) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dsm-doubao-hint",
						children: t("accounts.importMasked")
					}),
					error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dsm-doubao-err",
						children: error
					}) : null
				]
			});
		}
		/** Full account pool interaction: membership, manual order, probes and actions. */
		function AccountPool({ t, settingsScope, onAccountsChanged }) {
			const [accounts, setAccounts] = (0, react.useState)([]);
			const [models, setModels] = (0, react.useState)([]);
			const [pool, setPool] = (0, react.useState)({});
			const [busy, setBusy] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)("");
			const [, setTick] = (0, react.useState)(0);
			const config = (0, react.useMemo)(() => scopeConfig(settingsScope), [settingsScope, pool]);
			const selected = (0, react.useMemo)(() => new Set(pool.memberAccountIds ?? []), [pool.memberAccountIds]);
			const ordered = (0, react.useMemo)(() => {
				const rank = new Map((pool.orderAccountIds ?? []).map((id, i) => [id, i]));
				return [...accounts].sort((a, b) => (rank.get(a.accountId) ?? Number.MAX_SAFE_INTEGER) - (rank.get(b.accountId) ?? Number.MAX_SAFE_INTEGER));
			}, [accounts, pool.orderAccountIds]);
			const refresh = (0, react.useCallback)(async () => {
				setBusy(true);
				setError("");
				try {
					const [usage, poolState] = await Promise.all([fetchDoubaoJson(`${DOUBAO_USAGE_PATH}?detail=fast`), fetchDoubaoJson(`${DOUBAO_POOL_PATH}?action=state`)]);
					setAccounts(poolState.accounts ?? usage.accounts ?? []);
					setModels(usage.models ?? []);
					setPool({
						...poolState.pool,
						probes: poolState.probes
					});
					onAccountsChanged?.();
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			}, [onAccountsChanged]);
			(0, react.useEffect)(() => {
				refresh();
			}, [refresh]);
			(0, react.useEffect)(() => {
				const timer = setInterval(() => setTick((n) => n + 1), 1e3);
				return () => clearInterval(timer);
			}, []);
			const postPool = async (action, extra = {}) => {
				setBusy(true);
				setError("");
				try {
					const result = await fetchDoubaoJson(`${DOUBAO_POOL_PATH}?action=${action}`, {
						method: "POST",
						body: JSON.stringify(extra)
					});
					if (result?.pool) setPool(result.pool);
					await refresh();
					return result;
				} catch (e) {
					setError(e instanceof Error ? e.message : String(e));
					return;
				} finally {
					setBusy(false);
				}
			};
			const persistPool = (patch) => {
				const next = {
					...pool,
					...patch
				};
				setPool(next);
				writeConfig(settingsScope, "pool", {
					...unwrap$3(config.pool),
					...patch
				});
			};
			const toggleMember = (id, checked) => {
				const members = new Set(pool.memberAccountIds ?? []);
				if (checked) members.add(id);
				else members.delete(id);
				persistPool({ memberAccountIds: [...members] });
			};
			const move = (id, delta) => {
				const order = ordered.map((a) => a.accountId);
				const from = order.indexOf(id);
				const to = from + delta;
				if (from < 0 || to < 0 || to >= order.length) return;
				[order[from], order[to]] = [order[to], order[from]];
				persistPool({ orderAccountIds: order });
			};
			const singleAction = (action, accountId) => postPool(action, { accountId });
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsm-doubao-section",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("accounts.title") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsm-doubao-field",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: pool.enabled === true,
								disabled: busy,
								onChange: (e) => persistPool({ enabled: e.target.checked })
							}), t("accounts.poolEnabled")] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("accounts.creditFloor"), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "number",
								min: 0,
								value: pool.creditFloor ?? 0,
								onChange: (e) => persistPool({ creditFloor: Number(e.target.value) })
							})] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", { children: [t("accounts.targetModel"), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								value: pool.targetModelId ?? "",
								onChange: (e) => persistPool({ targetModelId: e.target.value }),
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: "",
									children: "-"
								}), models.map((model) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: model.id,
									children: model.name
								}, model.id))]
							})] })
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsm-doubao-row-actions",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => persistPool({ memberAccountIds: ordered.map((a) => a.accountId) }),
								children: t("accounts.selectAll")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => persistPool({ memberAccountIds: [] }),
								children: t("accounts.clearAll")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => {
									postPool("test", { accountIds: [...selected] });
								},
								children: t("accounts.testBatch")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => {
									fetchDoubaoJson(`${DOUBAO_ACCOUNTS_REFRESH_PATH}`, {
										method: "POST",
										body: "{}"
									}).then(refresh).catch((e) => setError(String(e)));
								},
								children: t("accounts.refreshAccounts")
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsm-doubao-list",
						children: [ordered.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "dsm-doubao-hint",
							children: t("accounts.none")
						}) : null, ordered.map((account, index) => {
							const probe = pool.probes?.[account.accountId];
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: `dsm-doubao-row${account.active ? " dsm-doubao-row-active" : ""}`,
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
										type: "checkbox",
										"aria-label": t("accounts.member"),
										checked: selected.has(account.accountId),
										onChange: (e) => toggleMember(account.accountId, e.target.checked)
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dsm-doubao-row-main",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", {
											className: "dsm-doubao-row-title",
											title: account.nickname || account.uid || account.accountId,
											children: accountTitle(account)
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "dsm-doubao-hint",
											children: [
												account.active ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dsm-doubao-tag",
													children: t("accounts.active")
												}) : null,
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dsm-doubao-tag",
													children: t(`accounts.source.${account.source}`)
												}),
												account.expiresAtMs ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
													className: "dsm-doubao-tag",
													title: formatExpiry(account.expiresAtMs),
													children: [
														t("accounts.expires"),
														" ",
														formatExpiry(account.expiresAtMs)
													]
												}) : null,
												probe?.cooldownUntilMs && probe.cooldownUntilMs > Date.now() ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
													className: "dsm-doubao-tag",
													children: [
														t("accounts.cooled"),
														" ",
														countdownLabel(probe.cooldownUntilMs, t)
													]
												}) : null,
												probe ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "dsm-doubao-tag",
													children: probe.usable ? t("accounts.probe.ok") : t("accounts.probe.bad")
												}) : null
											]
										})]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "dsm-doubao-row-actions",
										children: [
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dsm-doubao-btn",
												disabled: busy || index === 0,
												onClick: () => move(account.accountId, -1),
												children: t("accounts.moveUp")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dsm-doubao-btn",
												disabled: busy || index === ordered.length - 1,
												onClick: () => move(account.accountId, 1),
												children: t("accounts.moveDown")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dsm-doubao-btn",
												disabled: busy,
												onClick: () => {
													singleAction("activate", account.accountId);
												},
												children: t("accounts.switch")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dsm-doubao-btn",
												disabled: busy,
												onClick: () => {
													singleAction("test", account.accountId);
												},
												children: t("accounts.test")
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)(VerifyAccountButton, {
												t,
												accountId: account.accountId
											}),
											/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
												type: "button",
												className: "dsm-doubao-btn",
												disabled: busy,
												onClick: () => {
													singleAction("remove", account.accountId);
												},
												children: t("accounts.remove")
											})
										]
									})
								]
							}, account.accountId);
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(OAuthSignIn, {
						t,
						onDone: refresh
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(CookieImport, {
						t,
						onDone: refresh
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(AccountTransfer, {
						t,
						onDone: refresh
					}),
					error ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dsm-doubao-err",
						children: error
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "dsm-doubao-btn",
						disabled: busy,
						onClick: () => {
							fetchDoubaoJson(`${DOUBAO_MODELS_REFRESH_PATH}`, {
								method: "POST",
								body: "{}"
							}).then(refresh).catch((e) => setError(String(e)));
						},
						children: t("models.refresh")
					})
				]
			});
		}
		// src/client/ModelLabel.tsx
		/** Keep below the host's 1017 badge at priority 0. */
		const MODEL_LABEL_PRIORITY = -105;
		const DOUBAO_PROVIDER_IDS = [DOUBAO_PROVIDER];
		const modelLabelState = {};
		function modelLabelVerdictOf(state = modelLabelState) {
			return {
				verdict: state.failure !== void 0 ? "failed" : state.injectRanAt !== void 0 ? state.seats === 0 ? "skipped" : "registered" : state.askedAt !== void 0 ? "parent-not-mounted" : "not-asked",
				askedAt: state.askedAt,
				injectRanAt: state.injectRanAt,
				failure: state.failure,
				slotKind: state.slotKind,
				seats: state.seats,
				rebinds: state.rebinds
			};
		}
		function publishModelLabelState(state = modelLabelState) {
			const view = modelLabelVerdictOf(state);
			try {
				globalThis.__dshDoubaoModelLabel__ = view;
			} catch {}
			return view;
		}
		function declaredSlotKind(slots, key) {
			if (!slots || typeof slots.spec !== "function") return void 0;
			try {
				const kind = slots.spec(key)?.kind;
				return kind === "single" || kind === "list" || kind === "keyed" || kind === "chain" ? kind : void 0;
			} catch {
				return;
			}
		}
		function modelLabelSeats(params) {
			const { name, kind, providerIds, priority } = params;
			if (kind !== "keyed") return [];
			return providerIds.map((key) => ({
				name,
				key,
				priority
			}));
		}
		function registerModelLabelSeats(seats, register) {
			const claimed = [];
			try {
				for (const seat of seats) claimed.push(register(seat));
			} catch (error) {
				for (const dispose of [...claimed].reverse()) try {
					dispose();
				} catch {}
				throw error;
			}
			return () => {
				for (const dispose of [...claimed].reverse()) try {
					dispose();
				} catch {}
			};
		}
		/** Claim the model-label seats using the HOST's declared slot shape. */
		function registerDoubaoModelLabel(slots, component) {
			modelLabelState.askedAt = Date.now();
			const refuse = (error) => {
				modelLabelState.failure = error instanceof Error ? error.message : String(error);
				console.error("[dsh-connect-doubao] model label slot failed to register (host provider unaffected):", error);
				publishModelLabelState();
			};
			try {
				return slots.inject("conversation.input.model.label", () => {
					modelLabelState.injectRanAt = Date.now();
					const kind = declaredSlotKind(slots, "conversation.input.model.label");
					const seats = modelLabelSeats({
						name: "conversation.input.model.label",
						kind,
						providerIds: DOUBAO_PROVIDER_IDS,
						priority: MODEL_LABEL_PRIORITY
					});
					modelLabelState.slotKind = kind ?? "unknown";
					modelLabelState.seats = seats.length;
					if (seats.length === 0) {
						modelLabelState.dispose = () => {};
						publishModelLabelState();
						return () => {};
					}
					try {
						const dispose = registerModelLabelSeats(seats, (seat) => slots.register(seat, component));
						publishModelLabelState();
						return dispose;
					} catch (error) {
						refuse(error);
						return () => {};
					}
				});
			} catch (error) {
				refuse(error);
				return () => {};
			}
		}
		const cache = {
			at: 0,
			rates: {}
		};
		const CACHE_MS = 6e4;
		async function ratesNow() {
			if (Date.now() - cache.at < CACHE_MS) return cache.rates;
			try {
				const body = await fetchDoubaoJson(`${DOUBAO_USAGE_PATH}?detail=fast`);
				const rates = {};
				for (const model of body?.models ?? []) if (typeof model?.creditMultiplier === "number") rates[model.id] = model.creditMultiplier;
				cache.rates = rates;
				cache.at = Date.now();
			} catch {}
			return cache.rates;
		}
		function badgeText(badge) {
			if (!badge || typeof badge !== "object") return void 0;
			const text = badge.text;
			if (typeof text === "string" && text !== "") return text;
			if (typeof text === "number") return String(text);
		}
		/** Inline model-picker label: Doubao rows get a multiplier chip. */
		function DoubaoModelLabel(props) {
			const providerId = props?.provider?.id;
			const model = props?.model ?? {};
			const name = typeof model.name === "string" ? model.name : "";
			const [rates, setRates] = (0, react.useState)(cache.rates);
			(0, react.useEffect)(() => {
				let live = true;
				ratesNow().then((next) => {
					if (live) setRates(next);
				});
				return () => {
					live = false;
				};
			}, [model.id]);
			if (providerId !== void 0 && providerId !== "doubao") {
				const label = badgeText(model.badge);
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: "dsm-doubao-model-label",
					children: [name, label ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dsm-doubao-tag",
						children: label
					}) : null]
				});
			}
			const rate = rates[model.id];
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				className: "dsm-doubao-model-label",
				children: [name, rate === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: "dsm-doubao-model-rate",
					children: [" · x", rate.toFixed(2)]
				})]
			});
		}
		// src/client/DoubaoCard.tsx
		function unwrap$2(value) {
			let current = value;
			for (let i = 0; i < 8 && current && typeof current === "object" && typeof current.get === "function"; i += 1) current = current.get();
			return current;
		}
		function scopeValue$1(scope) {
			return scope ? unwrap$2(scope.getSnapshot().value) : void 0;
		}
		async function write(scope, field, value) {
			if (!scope) return;
			await scope.set(field, value);
		}
		function toDrafts(models, value) {
			const enabled = new Set(Array.isArray(value?.enabledModelIds) ? value.enabledModelIds : []);
			const defaultAll = enabled.size === 0;
			const images = new Set(value?.imageModelIds ?? []);
			const explicitImages = value?.imageSelectionExplicit === true;
			const off = new Set(value?.offModelIds ?? []);
			const budgets = value?.contextBudgets ?? {};
			const efforts = value?.defaultThinkingEfforts ?? {};
			return models.map((model) => {
				const supported = model.reasoning?.supportedEfforts ?? [];
				const effort = efforts[model.id] ?? model.reasoning?.defaultEffort ?? (supported.includes("high") ? "high" : supported[0] ?? "");
				return {
					id: model.id,
					name: model.name,
					enabled: defaultAll ? true : enabled.has(model.id),
					multiplier: model.creditMultiplier,
					contextWindow: budgets[model.id] ?? model.contextWindow,
					effort,
					images: explicitImages ? images.has(model.id) : model.supportsImages === true,
					off: off.has(model.id)
				};
			});
		}
		function useNow(intervalMs) {
			const [now, setNow] = (0, react.useState)(() => Date.now());
			(0, react.useEffect)(() => {
				const timer = setInterval(() => setNow(Date.now()), intervalMs);
				return () => clearInterval(timer);
			}, [intervalMs]);
			return now;
		}
		function formatRemaining(ms, t) {
			if (ms <= 0) return `0${t("credits.unit.s")}`;
			const totalSec = Math.floor(ms / 1e3);
			const d = Math.floor(totalSec / 86400);
			const h = Math.floor(totalSec % 86400 / 3600);
			const m = Math.floor(totalSec % 3600 / 60);
			const s = totalSec % 60;
			if (d > 0) return `${d}${t("credits.unit.d")} ${h}${t("credits.unit.h")} ${m}${t("credits.unit.m")}`;
			if (h > 0) return `${h}${t("credits.unit.h")} ${m}${t("credits.unit.m")}`;
			if (m > 0) return `${m}${t("credits.unit.m")} ${s}${t("credits.unit.s")}`;
			return `${s}${t("credits.unit.s")}`;
		}
		function CheckinBadge({ checkin, onRefresh }) {
			const [launching, setLaunching] = (0, react.useState)(false);
			const [hint, setHint] = (0, react.useState)();
			if (checkin === void 0) return null;
			if (checkin.outcome === "inactive" || checkin.outcome === "ineligible") return null;
			if (checkin.outcome === "done") return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				className: "dsm-doubao-pill",
				title: checkin.message,
				children: ["✔ 今日已签到", checkin.streak === void 0 ? "" : `（连续 ${checkin.streak} 天）`]
			});
			if (checkin.outcome === "unclaimed") {
				const launch = async () => {
					setLaunching(true);
					setHint(void 0);
					try {
						const result = await fetchDoubaoJson(DOUBAO_CHECKIN_LAUNCH_PATH, {
							method: "POST",
							body: "{}"
						});
						if (result.ok && result.launched) setHint("已拉起豆包电脑版，签到完成后点刷新即可更新额度");
						else setHint("未能自动拉起豆包电脑版，请手动打开豆包电脑版完成签到");
					} catch {
						setHint("拉起豆包电脑版失败，请手动打开豆包电脑版完成签到");
					} finally {
						setLaunching(false);
					}
				};
				return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: "dsm-doubao-row-actions",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "dsm-doubao-pill dsm-doubao-pill-warn",
							children: [
								"今日未签 · 可领 ",
								checkin.points === void 0 ? "" : `${checkin.points} `,
								"额度"
							]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dsm-doubao-btn",
							disabled: launching,
							onClick: () => {
								launch();
							},
							children: launching ? "拉起中…" : "去电脑版签到"
						}),
						hint === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dsm-doubao-hint",
							children: hint
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dsm-doubao-btn",
							onClick: onRefresh,
							children: "刷新额度"
						})] })
					]
				});
			}
			return null;
		}
		function QuotaSummary({ t, usage, onRefresh, busy }) {
			const now = useNow(3e4);
			const windows = usage?.windows ?? [];
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsm-doubao-quota",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dsm-doubao-hint",
						children: t("card.quota")
					}),
					usage?.exhausted ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dsm-doubao-pill dsm-doubao-pill-warn",
						children: t("card.quotaExhausted")
					}) : null,
					usage?.planName ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
						className: "dsm-doubao-tag",
						children: [
							t("card.plan"),
							": ",
							usage.planName
						]
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(CheckinBadge, {
						checkin: usage?.checkin,
						onRefresh
					}),
					windows.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "dsm-doubao-hint",
						children: t("card.quotaNone")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dsm-doubao-quota-windows",
						children: windows.map((window, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "dsm-doubao-pill",
							children: [
								t(`credits.window.${window.windowType}`),
								window.unlimited ? ` ${t("credits.unlimited")}` : ` ${window.used}/${window.total} · ${t("credits.remaining")} ${window.remainingPercent}%`,
								window.endTimeMs ? ` · ${t("credits.reset")} ${formatRemaining(window.endTimeMs - now, t)}` : ""
							]
						}, `${window.windowType}-${index}`))
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "dsm-doubao-spacer" }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "dsm-doubao-btn",
						disabled: busy,
						onClick: onRefresh,
						children: t("card.refresh")
					})
				]
			});
		}
		function ModelsPanel({ t, settingsScope, usage, reload }) {
			const value = scopeValue$1(settingsScope);
			const [draft, setDraft] = (0, react.useState)(() => toDrafts(usage?.models ?? [], value));
			const [busy, setBusy] = (0, react.useState)(false);
			const [message, setMessage] = (0, react.useState)("");
			(0, react.useEffect)(() => {
				setDraft(toDrafts(usage?.models ?? [], value));
			}, [usage?.models, settingsScope]);
			const patch = (id, next) => setDraft((rows) => rows.map((row) => row.id === id ? {
				...row,
				...next
			} : row));
			const save = async () => {
				setBusy(true);
				setMessage("");
				try {
					await fetchDoubaoJson(`${DOUBAO_SAVE_PATH}`, {
						method: "POST",
						body: JSON.stringify({
							enabledModelIds: draft.filter((m) => m.enabled).map((m) => m.id),
							imageModelIds: draft.filter((m) => m.images).map((m) => m.id),
							offModelIds: draft.filter((m) => m.off).map((m) => m.id),
							contextBudgets: Object.fromEntries(draft.map((m) => [m.id, m.contextWindow])),
							defaultThinkingEfforts: Object.fromEntries(draft.filter((m) => m.effort).map((m) => [m.id, m.effort]))
						})
					});
					setMessage(t("models.saved"));
					write(settingsScope, "enabledModelIds", draft.filter((m) => m.enabled).map((m) => m.id));
					write(settingsScope, "imageModelIds", draft.filter((m) => m.images).map((m) => m.id));
					write(settingsScope, "offModelIds", draft.filter((m) => m.off).map((m) => m.id));
					write(settingsScope, "contextBudgets", Object.fromEntries(draft.map((m) => [m.id, m.contextWindow])));
					write(settingsScope, "defaultThinkingEfforts", Object.fromEntries(draft.filter((m) => m.effort).map((m) => [m.id, m.effort])));
					await reload();
				} catch (e) {
					setMessage(e instanceof Error ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			};
			const refreshCatalog = async (path) => {
				setBusy(true);
				try {
					await fetchDoubaoJson(path, {
						method: "POST",
						body: "{}"
					});
					await reload();
				} catch (e) {
					setMessage(e instanceof Error ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			};
			const testModel = async (id, speed) => {
				setBusy(true);
				try {
					const body = await fetchDoubaoJson(`${speed ? DOUBAO_TPS_PATH : DOUBAO_PROBE_PATH}?model=${encodeURIComponent(id)}`, {
						method: "POST",
						body: "{}"
					});
					setMessage(`${id}: ${JSON.stringify(body)}`);
				} catch (e) {
					setMessage(e instanceof Error ? e.message : String(e));
				} finally {
					setBusy(false);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsm-doubao-section",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("models.title") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsm-doubao-row-actions",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => {
									refreshCatalog(DOUBAO_MODELS_REFRESH_PATH);
								},
								children: t("models.refresh")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => {
									refreshCatalog(DOUBAO_MULTIPLIERS_REFRESH_PATH);
								},
								children: t("models.refreshMultipliers")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
								className: "dsm-doubao-field",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "checkbox",
									checked: value?.autoRefreshMultipliers !== false,
									onChange: (e) => {
										write(settingsScope, "autoRefreshMultipliers", e.target.checked);
									}
								}), t("models.autoMultipliers")]
							})
						]
					}),
					draft.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "dsm-doubao-hint",
						children: t("models.none")
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("table", {
						className: "dsm-doubao-table",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("thead", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("tr", { children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("models.enabled") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("models.name") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("models.multiplier") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("models.defaultEffort") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("models.images") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("models.offThinking") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("models.contextBudget") }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("th", { children: t("accounts.test") })
						] }) }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("tbody", { children: draft.map((model) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("tr", { children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: model.enabled,
								onChange: (e) => patch(model.id, { enabled: e.target.checked })
							}) }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("td", { children: [model.name, model.multiplier === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dsm-doubao-tag",
								children: t("models.free")
							}) : null] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: model.multiplier === void 0 ? "-" : `x${model.multiplier.toFixed(2)}` }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								value: model.effort,
								onChange: (e) => patch(model.id, { effort: e.target.value }),
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: "",
									children: "-"
								}), (usage?.models?.find((m) => m.id === model.id)?.reasoning?.supportedEfforts ?? []).map((effort) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: effort,
									children: effort
								}, effort))]
							}) }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: model.images,
								onChange: (e) => patch(model.id, { images: e.target.checked })
							}) }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: model.off,
								onChange: (e) => patch(model.id, { off: e.target.checked })
							}) }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("td", { children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "number",
								min: 1,
								value: model.contextWindow,
								onChange: (e) => patch(model.id, { contextWindow: Number(e.target.value) })
							}) }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("td", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => {
									testModel(model.id, false);
								},
								children: t("models.test")
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => {
									testModel(model.id, true);
								},
								children: t("models.speed")
							})] })
						] }, model.id)) })]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsm-doubao-row-actions",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn dsm-doubao-btn-active",
								disabled: busy,
								onClick: () => {
									save();
								},
								children: busy ? t("models.saving") : t("models.save")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								disabled: busy,
								onClick: () => setDraft(toDrafts(usage?.models ?? [], value)),
								children: t("models.discard")
							}),
							message ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dsm-doubao-hint",
								children: message
							}) : null
						]
					})
				]
			});
		}
		function CapabilitiesPanel({ t, settingsScope, setSidebarPanelWanted }) {
			const value = scopeValue$1(settingsScope);
			const iconSkin = usePluginIconStyle();
			const localProxy = value?.localProxy ?? {};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsm-doubao-section-grid",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dsm-doubao-section",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("caps.title") }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dsm-doubao-field",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: value?.imageToolEnabled === true,
								onChange: (e) => {
									write(settingsScope, "imageToolEnabled", e.target.checked);
								}
							}), t("caps.imageTool")]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dsm-doubao-field",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: value?.webSearch?.enabled === true,
								onChange: (e) => {
									write(settingsScope, "webSearch", {
										...value?.webSearch ?? {},
										enabled: e.target.checked
									});
								}
							}), t("caps.webSearch")]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dsm-doubao-field",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: value?.showCreditsInMainUi !== false,
								onChange: (e) => {
									write(settingsScope, "showCreditsInMainUi", e.target.checked);
								}
							}), t("caps.showCredits")]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dsm-doubao-field",
							children: [t("caps.creditPosition"), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								value: value?.creditPosition ?? "composer",
								onChange: (e) => {
									write(settingsScope, "creditPosition", e.target.value);
								},
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: "composer",
									children: t("caps.position.composer")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: "stats",
									children: t("caps.position.stats")
								})]
							})]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dsm-doubao-field",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: value?.sidebarPanel === true,
								onChange: (e) => {
									write(settingsScope, "sidebarPanel", e.target.checked).then(() => setSidebarPanelWanted?.(e.target.checked));
								}
							}), t("caps.sidebarPanel")]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dsm-doubao-field",
							children: [t("caps.iconSkin"), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
								value: iconSkin,
								onChange: (e) => setPluginIconStyle(e.target.value),
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: "original",
									children: t("caps.icon.original")
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: "claude",
									children: t("caps.icon.claude")
								})]
							})]
						})
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "dsm-doubao-section",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("caps.localProxy") }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
							className: "dsm-doubao-field",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
								type: "checkbox",
								checked: localProxy.enabled === true,
								onChange: (e) => {
									write(settingsScope, "localProxy", {
										...localProxy,
										enabled: e.target.checked
									});
								}
							}), t("caps.localProxyEnable")]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
							className: "dsm-doubao-hint",
							children: [
								t("caps.localProxyKey"),
								": ",
								localProxy.maskedKey || localProxy.token || t("caps.localProxyMasked")
							]
						})
					]
				})]
			});
		}
		function formatProbeFailure(probe) {
			const parts = [];
			if (typeof probe.kind === "string" && probe.kind.trim() !== "") parts.push(probe.kind.trim());
			if (typeof probe.status === "number" && probe.status > 0) parts.push(`HTTP ${probe.status}`);
			if (typeof probe.message === "string" && probe.message.trim() !== "") parts.push(probe.message.trim());
			return parts.join(" · ");
		}
		function DiagnosticsPanel({ t, settingsScope, usage, verdict, onRefresh }) {
			const value = scopeValue$1(settingsScope);
			const now = useNow(1e3);
			const [clearing, setClearing] = (0, react.useState)(false);
			const [clearNotice, setClearNotice] = (0, react.useState)("");
			const active = usage?.accounts?.find((account) => account.active || account.accountId === usage.activeAccountId);
			const probes = usage?.probes ?? {};
			const cooling = Object.entries(probes).filter((entry) => typeof entry[1]?.cooldownUntilMs === "number" && entry[1].cooldownUntilMs > now);
			const clearCooldown = async () => {
				setClearing(true);
				setClearNotice("");
				try {
					const result = await fetchDoubaoJson(`${DOUBAO_POOL_PATH}?action=clear-cooldown`, {
						method: "POST",
						body: "{}"
					});
					if (result.ok) {
						await onRefresh?.();
						setClearNotice(typeof result.cleared === "number" ? `${t("diag.cooldownCleared")} (${result.cleared})` : t("diag.cooldownCleared"));
					} else setClearNotice(result.error || t("diag.cooldownClearFailed"));
				} catch (error) {
					setClearNotice(error instanceof Error ? error.message : t("diag.cooldownClearFailed"));
				} finally {
					setClearing(false);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsm-doubao-section",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h4", { children: t("diag.title") }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
						className: "dsm-doubao-hint",
						children: [
							t("diag.plugin"),
							": ",
							value?.enabled === false ? "off" : "on"
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
						className: "dsm-doubao-hint",
						children: [
							t("diag.activeAccount"),
							": ",
							active ? `${active.nickname || active.uid} (${t(`accounts.source.${active.source}`)}, ${formatExpiry(active.expiresAtMs)})` : "-"
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsm-doubao-list",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "dsm-doubao-row-actions",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
									className: "dsm-doubao-hint",
									children: [
										t("diag.cooldown"),
										": ",
										cooling.length === 0 ? "-" : ""
									]
								}),
								cooling.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "dsm-doubao-btn dsm-doubao-btn-compact",
									disabled: clearing,
									onClick: () => {
										clearCooldown();
									},
									children: clearing ? t("diag.clearingCooldown") : t("diag.clearCooldown")
								}) : null,
								clearNotice ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "dsm-doubao-hint",
									children: clearNotice
								}) : null
							]
						}), cooling.map(([id, probe]) => {
							const account = usage?.accounts?.find((a) => a.accountId === id);
							const label = account?.nickname ? `${account.nickname} (${id})` : id;
							const failure = formatProbeFailure(probe);
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
								className: "dsm-doubao-hint",
								children: [
									label,
									": ",
									t("diag.cooldownRemaining"),
									" ",
									formatRemaining(probe.cooldownUntilMs - now, t),
									failure ? ` · ${failure}` : ""
								]
							}, id);
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("p", {
						className: "dsm-doubao-hint",
						children: [
							t("diag.modelLabel"),
							": ",
							verdict.verdict === "registered" ? t("diag.modelLabelOk") : verdict.verdict === "skipped" ? t("diag.modelLabelSkipped") : verdict.verdict === "failed" ? `${t("diag.modelLabelFail")}: ${verdict.failure ?? ""}` : t("diag.modelLabelPending"),
							verdict.slotKind ? ` (${verdict.slotKind}, ${verdict.seats ?? 0})` : ""
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
						className: "dsm-doubao-field",
						children: [t("diag.pollInterval"), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("select", {
							value: Number(value?.pollIntervalMs) || 3e5,
							onChange: (e) => {
								write(settingsScope, "pollIntervalMs", Number(e.target.value));
							},
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: 6e4,
									children: t("diag.pollInterval.1m")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: 3e5,
									children: t("diag.pollInterval.5m")
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("option", {
									value: 9e5,
									children: t("diag.pollInterval.15m")
								})
							]
						})]
					})
				]
			});
		}
		/** The four-tab settings/page card, matching WorkBuddy's registration path. */
		function DoubaoCard(props) {
			const { t, settingsScope, surface = "settings", backToConversation, setSidebarPanelWanted } = props;
			if (t === void 0) throw new Error("Doubao plugin card requires its translation function");
			ensureStyles();
			const pageSurface = surface === "page";
			const [usage, setUsage] = (0, react.useState)();
			const [tab, setTab] = (0, react.useState)("accounts");
			const [busy, setBusy] = (0, react.useState)(false);
			const [revision, setRevision] = (0, react.useState)(0);
			const [enabledLocal, setEnabledLocal] = (0, react.useState)();
			const verdict = (0, react.useMemo)(() => props.modelLabelVerdict?.() ?? modelLabelVerdictOf(), [props.modelLabelVerdict, revision]);
			const reload = (0, react.useCallback)(async (force = false) => {
				setBusy(true);
				try {
					setUsage(await fetchDoubaoJson(`${DOUBAO_USAGE_PATH}${force ? "?detail=full&refresh=1" : "?detail=fast"}`));
				} catch {} finally {
					setBusy(false);
				}
			}, []);
			(0, react.useEffect)(() => {
				reload();
			}, [reload]);
			(0, react.useEffect)(() => settingsScope?.subscribe?.(() => setRevision((n) => n + 1)), [settingsScope]);
			const value = scopeValue$1(settingsScope);
			const enabled = enabledLocal ?? value?.enabled !== false;
			const tabs = [
				{
					key: "accounts",
					label: t("tab.accounts")
				},
				{
					key: "models",
					label: t("tab.models")
				},
				{
					key: "capabilities",
					label: t("tab.capabilities")
				},
				{
					key: "diag",
					label: t("tab.diag")
				}
			];
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "dsm-doubao-root",
				"data-surface": surface,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "dsm-doubao-header",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)(PluginIcon, {
								size: 20,
								className: "dsm-doubao-nav-icon"
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dsm-doubao-title",
								children: t("card.title")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "dsm-doubao-hint",
								children: t("card.desc")
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "dsm-doubao-spacer" }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("label", {
								className: "dsm-doubao-field",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("input", {
									type: "checkbox",
									checked: enabled,
									onChange: (e) => {
										setEnabledLocal(e.target.checked);
										write(settingsScope, "enabled", e.target.checked);
									}
								}), t("card.enabled")]
							}),
							pageSurface && backToConversation ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "dsm-doubao-btn",
								onClick: backToConversation,
								children: t("card.back")
							}) : null
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(QuotaSummary, {
						t,
						usage,
						onRefresh: () => {
							reload(true);
						},
						busy
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dsm-doubao-tabs",
						role: "tablist",
						"aria-label": t("tabs.aria"),
						children: tabs.map((entry) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							role: "tab",
							id: `dsm-doubao-tab-${entry.key}`,
							"aria-controls": `dsm-doubao-panel-${entry.key}`,
							"aria-selected": tab === entry.key,
							className: `dsm-doubao-tab${tab === entry.key ? " dsm-doubao-tab-active" : ""}`,
							onClick: () => setTab(entry.key),
							children: entry.label
						}, entry.key))
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dsm-doubao-panel",
						role: "tabpanel",
						id: "dsm-doubao-panel-accounts",
						"aria-labelledby": "dsm-doubao-tab-accounts",
						hidden: tab !== "accounts",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AccountPool, {
							t,
							settingsScope,
							onAccountsChanged: reload
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dsm-doubao-panel",
						role: "tabpanel",
						id: "dsm-doubao-panel-models",
						"aria-labelledby": "dsm-doubao-tab-models",
						hidden: tab !== "models",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ModelsPanel, {
							t,
							settingsScope,
							usage,
							reload
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dsm-doubao-panel",
						role: "tabpanel",
						id: "dsm-doubao-panel-capabilities",
						"aria-labelledby": "dsm-doubao-tab-capabilities",
						hidden: tab !== "capabilities",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(CapabilitiesPanel, {
							t,
							settingsScope,
							setSidebarPanelWanted
						})
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "dsm-doubao-panel",
						role: "tabpanel",
						id: "dsm-doubao-panel-diag",
						"aria-labelledby": "dsm-doubao-tab-diag",
						hidden: tab !== "diag",
						children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(DiagnosticsPanel, {
							t,
							settingsScope,
							usage,
							verdict,
							onRefresh: () => reload(true)
						})
					})
				]
			});
		}
		// src/client/ComposerCredits.tsx
		function unwrap$1(value) {
			let current = value;
			for (let i = 0; i < 8 && current && typeof current === "object" && typeof current.get === "function"; i += 1) current = current.get();
			return current;
		}
		function scopeValue(scope) {
			return scope ? unwrap$1(scope.getSnapshot().value) : void 0;
		}
		function selectedProvider(projection) {
			const provider = projection?.next?.provider ?? projection?.lastUsed?.provider;
			if (typeof provider !== "string" || provider === "") return void 0;
			return provider.endsWith("-vision") ? provider.slice(0, -7) : provider;
		}
		function countdown(ms, t) {
			if (!ms) return "-";
			const seconds = Math.max(0, Math.ceil((ms - Date.now()) / 1e3));
			return seconds === 0 ? t("credits.reset") : `${seconds}s`;
		}
		function windowLabel(type, t) {
			return t(`credits.window.${type}`);
		}
		/** Readout shown in composer/stats seats only for a selected Doubao session. */
		function ComposerCreditsGate(props) {
			const { t, position, settingsScope, useProjection, hostShowCredits, onOpenSettings } = props;
			const [, setRevision] = (0, react.useState)(0);
			const projection = useProjection?.("modelSelection");
			const provider = selectedProvider(projection);
			(0, react.useEffect)(() => settingsScope?.subscribe?.(() => setRevision((n) => n + 1)), [settingsScope]);
			const value = scopeValue(settingsScope);
			const show = hostShowCredits === void 0 ? value?.showCreditsInMainUi !== false : hostShowCredits;
			const wantedPosition = value?.creditPosition === "stats" ? "stats" : "composer";
			if (provider !== "doubao" || !show || wantedPosition !== position) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ComposerCredits, {
				t,
				provider,
				onOpenSettings,
				settingsScope
			});
		}
		function ComposerCredits({ t, onOpenSettings, settingsScope }) {
			const [usage, setUsage] = (0, react.useState)();
			const [open, setOpen] = (0, react.useState)(false);
			const [accounts, setAccounts] = (0, react.useState)([]);
			const interval = Number(scopeValue(settingsScope)?.pollIntervalMs) || 3e5;
			(0, react.useEffect)(() => {
				let live = true;
				const load = async () => {
					try {
						const body = await fetchDoubaoJson(`${DOUBAO_USAGE_PATH}?detail=fast`);
						if (live) setUsage(body);
					} catch {}
				};
				load();
				const timer = setInterval(load, interval);
				return () => {
					live = false;
					clearInterval(timer);
				};
			}, [interval]);
			const toggle = async () => {
				setOpen((value) => !value);
				if (!open) try {
					const body = await fetchDoubaoJson(`${DOUBAO_POOL_PATH}?action=state`);
					setAccounts(body?.accounts ?? []);
				} catch {}
			};
			const switchAccount = async (accountId) => {
				try {
					await fetchDoubaoJson(`${DOUBAO_POOL_PATH}?action=activate`, {
						method: "POST",
						body: JSON.stringify({ accountId })
					});
					setOpen(false);
					setUsage(await fetchDoubaoJson(`${DOUBAO_USAGE_PATH}?detail=fast`));
				} catch {}
			};
			const windows = usage?.windows ?? [];
			const primary = windows[0];
			const label = primary ? primary.unlimited ? t("credits.unlimited") : `${primary.remainingPercent}%` : t("card.quotaNone");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				className: "dsm-doubao-popover",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: `dsm-doubao-pill${usage?.exhausted ? " dsm-doubao-pill-warn" : ""}`,
					onClick: toggle,
					children: label
				}), open ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
					className: "dsm-doubao-popover-card",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: t("credits.title") }),
						windows.map((window, i) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "dsm-doubao-window",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: windowLabel(window.windowType, t) }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: window.unlimited ? t("credits.unlimited") : `${t("credits.remaining")} ${window.remainingPercent}%` }),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: countdown(window.endTimeMs, t) })
							]
						}, `${window.windowType}-${i}`)),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "dsm-doubao-hint",
							children: usage?.planName ? `${t("card.plan")}: ${usage.planName}` : ""
						}),
						accounts.map((account) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
							type: "button",
							className: "dsm-doubao-btn",
							onClick: () => {
								switchAccount(account.accountId);
							},
							children: [
								t("credits.quickSwitch"),
								": ",
								account.nickname || account.uid
							]
						}, account.accountId)),
						onOpenSettings ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "dsm-doubao-btn",
							onClick: onOpenSettings,
							children: t("credits.openSettings")
						}) : null
					]
				}) : null]
			});
		}
		/**
		* Pure formatter for the turn pill: the value is the REMAINING quota share
		* (`remainingPercent`), never the amount consumed this turn. Kept separate
		* from the component so it is assertable without a browser fetch.
		*/
		function turnCreditsText(t, window) {
			if (!window) return "";
			const value = window.unlimited ? t("credits.unlimited") : `${window.remainingPercent ?? 0}%`;
			return `${t("turn.remaining")}: ${value}`;
		}
		/** Assistant-actions pill for the current turn, displays remaining quota. */
		function DoubaoTurnCredits({ t }) {
			const [usage, setUsage] = (0, react.useState)();
			(0, react.useEffect)(() => {
				let live = true;
				fetchDoubaoJson(`${DOUBAO_USAGE_PATH}?detail=fast`).then((body) => {
					if (live) setUsage(body);
				}).catch(() => {});
				return () => {
					live = false;
				};
			}, []);
			if (!usage || usage.windows.length === 0) return null;
			const window = usage.windows[0];
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
				className: "dsm-doubao-turn",
				children: turnCreditsText(t, window)
			});
		}
		const locales = {
			zh: {
				"nav.panel": "豆包",
				"card.title": "豆包连接",
				"card.desc": "管理账号、模型、额度与诊断",
				"card.back": "返回对话",
				"card.refresh": "刷新",
				"card.enabled": "启用豆包供应商",
				"card.quota": "额度概览",
				"card.quotaNone": "暂无额度数据",
				"card.quotaExhausted": "额度已耗尽",
				"card.plan": "套餐",
				"card.resetAt": "下次重置",
				"tabs.aria": "豆包设置分区",
				"tab.accounts": "账号",
				"tab.models": "模型",
				"tab.capabilities": "能力",
				"tab.diag": "诊断",
				"accounts.title": "账号池",
				"accounts.member": "入池",
				"accounts.selectAll": "全选",
				"accounts.clearAll": "全不选",
				"accounts.moveUp": "上移",
				"accounts.moveDown": "下移",
				"accounts.active": "当前",
				"accounts.source.web": "网页",
				"accounts.source.desktop": "桌面",
				"accounts.source.import": "导入",
				"accounts.expires": "到期",
				"accounts.cooled": "冷却中",
				"accounts.probe.ok": "探测正常",
				"accounts.probe.bad": "探测异常",
				"accounts.poolEnabled": "启用自动换号",
				"accounts.creditFloor": "额度安全线",
				"accounts.targetModel": "测试目标模型",
				"accounts.testBatch": "批量测试",
				"accounts.refreshAccounts": "刷新账号",
				"accounts.switch": "切换",
				"accounts.test": "测试",
				"accounts.remove": "移除",
				"accounts.verify": "过验证",
				"accounts.verifyBusy": "正在打开验证窗口…",
				"accounts.verifyOk": "已为该账号打开验证窗口，在窗口中发一句话完成验证后关闭即可",
				"accounts.add": "扫码添加",
				"accounts.oauthStart": "生成二维码",
				"accounts.oauthCancel": "取消扫码",
				"accounts.oauthWaiting": "等待扫码…",
				"accounts.oauthDone": "登录完成",
				"accounts.oauthExpired": "二维码已过期",
				"accounts.oauthUrl": "扫码链接",
				"accounts.oauthGuide": "已自动弹出独立登录浏览器窗口，请在弹出的窗口中扫码登录，登录成功后窗口会自动关闭并回填账号",
				"accounts.oauthBrowserOnly": "请仅在自动弹出的独立登录浏览器窗口中登录；普通浏览器没有调试通道，无法自动回调。",
				"accounts.oauthCancelled": "已取消扫码登录",
				"accounts.cookieLogin": "粘贴 Cookie 导入",
				"accounts.cookiePlaceholder": "从浏览器开发者工具复制 Cookie 请求头粘贴到此处",
				"accounts.cookiePrivacy": "仅保存在本机保管库，输入内容不会回显",
				"accounts.cookieImport": "导入 Cookie",
				"accounts.cookieImporting": "正在导入…",
				"accounts.cookieImportEmpty": "请先粘贴 Cookie 请求头",
				"accounts.cookieImportOk": "Cookie 导入成功，账号列表已刷新",
				"accounts.cookieImportFailed": "Cookie 导入失败",
				"accounts.cookieCount": "Cookie 数量",
				"accounts.export": "导出账号",
				"accounts.import": "导入账号",
				"accounts.importPreview": "导入预览",
				"accounts.importConfirm": "确认导入",
				"accounts.importCancel": "取消导入",
				"accounts.importMasked": "仅显示脱敏预览，凭据不会在页面明文展示",
				"accounts.none": "暂无账号，先扫码添加或导入。",
				"models.title": "模型目录",
				"models.refresh": "刷新目录",
				"models.refreshMultipliers": "仅刷新倍率",
				"models.autoMultipliers": "6 小时自动刷新倍率",
				"models.enabled": "启用",
				"models.multiplier": "倍率",
				"models.free": "免费",
				"models.defaultEffort": "默认推理档",
				"models.images": "图片输入",
				"models.offThinking": "可关闭思考",
				"models.contextBudget": "上下文预算",
				"models.test": "测试",
				"models.speed": "测速",
				"models.save": "保存模型设置",
				"models.discard": "放弃草稿",
				"models.saving": "保存中…",
				"models.saved": "已保存",
				"models.none": "暂无模型，先刷新目录。",
				"models.name": "模型",
				"caps.title": "能力",
				"caps.imageTool": "豆包生图工具",
				"caps.webSearch": "接管联网搜索",
				"caps.showCredits": "主界面显示额度胶囊",
				"caps.creditPosition": "胶囊位置",
				"caps.position.composer": "输入框",
				"caps.position.stats": "状态栏",
				"caps.sidebarPanel": "侧边栏常驻入口",
				"caps.localProxy": "本地反向代理网关",
				"caps.localProxyEnable": "启用本地网关",
				"caps.localProxyKey": "网关密钥",
				"caps.localProxyMasked": "已配置（掩码）",
				"caps.iconSkin": "图标皮肤",
				"caps.icon.original": "原版彩色",
				"caps.icon.claude": "极简单色",
				"diag.title": "诊断",
				"diag.plugin": "插件状态",
				"diag.activeAccount": "活跃账号来源与到期",
				"diag.cooldown": "冷却与探测摘要",
				"diag.cooldownRemaining": "剩",
				"diag.clearCooldown": "清除冷却",
				"diag.clearingCooldown": "清除中…",
				"diag.cooldownCleared": "已清除账号冷却",
				"diag.cooldownClearFailed": "清除冷却失败",
				"diag.modelLabel": "模型徽标注册诊断",
				"diag.modelLabelOk": "已注册",
				"diag.modelLabelFail": "注册失败",
				"diag.modelLabelPending": "等待宿主挂载",
				"diag.modelLabelSkipped": "宿主为 single 槽位，已跳过注册（不抢占 WorkBuddy 徽标）",
				"diag.pollInterval": "状态刷新间隔",
				"diag.pollInterval.1m": "1 分钟",
				"diag.pollInterval.5m": "5 分钟",
				"diag.pollInterval.15m": "15 分钟",
				"credits.title": "豆包额度",
				"credits.openSettings": "打开设置",
				"credits.quickSwitch": "快速切换账号",
				"credits.window.5h": "5 小时",
				"credits.window.7d": "7 天",
				"credits.window.package": "套餐",
				"credits.window.monthly": "月",
				"credits.window.other": "其他",
				"credits.unlimited": "不限",
				"credits.exemption": "豁免",
				"credits.remaining": "剩余",
				"credits.reset": "重置",
				"credits.unit.d": "天",
				"credits.unit.h": "时",
				"credits.unit.m": "分",
				"credits.unit.s": "秒",
				"turn.credits": "本轮消耗",
				"turn.remaining": "剩余额度",
				"turn.none": "本轮暂无额度数据"
			},
			en: {
				"nav.panel": "Doubao",
				"card.title": "Doubao Connect",
				"card.desc": "Manage accounts, models, quota and diagnostics",
				"card.back": "Back to conversation",
				"card.refresh": "Refresh",
				"card.enabled": "Enable Doubao provider",
				"card.quota": "Quota overview",
				"card.quotaNone": "No quota data yet",
				"card.quotaExhausted": "Quota exhausted",
				"card.plan": "Plan",
				"card.resetAt": "Next reset",
				"tabs.aria": "Doubao settings sections",
				"tab.accounts": "Accounts",
				"tab.models": "Models",
				"tab.capabilities": "Capabilities",
				"tab.diag": "Diagnostics",
				"accounts.title": "Account pool",
				"accounts.member": "In pool",
				"accounts.selectAll": "Select all",
				"accounts.clearAll": "Clear all",
				"accounts.moveUp": "Move up",
				"accounts.moveDown": "Move down",
				"accounts.active": "Active",
				"accounts.source.web": "Web",
				"accounts.source.desktop": "Desktop",
				"accounts.source.import": "Import",
				"accounts.expires": "Expires",
				"accounts.cooled": "Cooling down",
				"accounts.probe.ok": "Probe OK",
				"accounts.probe.bad": "Probe failed",
				"accounts.poolEnabled": "Auto account switching",
				"accounts.creditFloor": "Credit safety floor",
				"accounts.targetModel": "Test target model",
				"accounts.testBatch": "Test all",
				"accounts.refreshAccounts": "Refresh accounts",
				"accounts.switch": "Switch",
				"accounts.test": "Test",
				"accounts.remove": "Remove",
				"accounts.verify": "Verify",
				"accounts.verifyBusy": "Opening verification window…",
				"accounts.verifyOk": "Verification window opened. Send one message there to clear the challenge, then close it.",
				"accounts.add": "Scan to sign in",
				"accounts.oauthStart": "Create QR code",
				"accounts.oauthCancel": "Cancel scan",
				"accounts.oauthWaiting": "Waiting for scan…",
				"accounts.oauthDone": "Signed in",
				"accounts.oauthExpired": "QR code expired",
				"accounts.oauthUrl": "Scan URL",
				"accounts.oauthGuide": "An isolated sign-in browser window has opened. Scan the QR code in that window; it will close automatically and add the account after sign-in.",
				"accounts.oauthBrowserOnly": "Sign in only in the isolated browser window opened automatically. A regular browser has no CDP channel and cannot call back.",
				"accounts.oauthCancelled": "Sign-in cancelled",
				"accounts.cookieLogin": "Paste Cookie to sign in",
				"accounts.cookiePlaceholder": "Copy the Cookie request header from browser DevTools and paste it here",
				"accounts.cookiePrivacy": "Stored only in the local vault; the pasted value is never echoed",
				"accounts.cookieImport": "Import Cookie",
				"accounts.cookieImporting": "Importing…",
				"accounts.cookieImportEmpty": "Paste a Cookie request header first",
				"accounts.cookieImportOk": "Cookie imported. Account list refreshed.",
				"accounts.cookieImportFailed": "Cookie import failed",
				"accounts.cookieCount": "Cookies",
				"accounts.export": "Export accounts",
				"accounts.import": "Import accounts",
				"accounts.importPreview": "Import preview",
				"accounts.importConfirm": "Confirm import",
				"accounts.importCancel": "Cancel import",
				"accounts.importMasked": "Masked preview only; credentials are never shown in clear text",
				"accounts.none": "No accounts yet. Scan to sign in or import.",
				"models.title": "Model catalog",
				"models.refresh": "Refresh catalog",
				"models.refreshMultipliers": "Refresh multipliers only",
				"models.autoMultipliers": "Auto refresh multipliers every 6h",
				"models.enabled": "Enabled",
				"models.multiplier": "Multiplier",
				"models.free": "Free",
				"models.defaultEffort": "Default reasoning effort",
				"models.images": "Image input",
				"models.offThinking": "Allow thinking off",
				"models.contextBudget": "Context budget",
				"models.test": "Test",
				"models.speed": "Speed",
				"models.save": "Save model settings",
				"models.discard": "Discard draft",
				"models.saving": "Saving…",
				"models.saved": "Saved",
				"models.none": "No models yet. Refresh the catalog first.",
				"models.name": "Model",
				"caps.title": "Capabilities",
				"caps.imageTool": "Doubao image tool",
				"caps.webSearch": "Take over web search",
				"caps.showCredits": "Show quota pill in main UI",
				"caps.creditPosition": "Pill position",
				"caps.position.composer": "Composer",
				"caps.position.stats": "Stats",
				"caps.sidebarPanel": "Persistent sidebar entry",
				"caps.localProxy": "Local reverse proxy gateway",
				"caps.localProxyEnable": "Enable local gateway",
				"caps.localProxyKey": "Gateway key",
				"caps.localProxyMasked": "Configured (masked)",
				"caps.iconSkin": "Icon skin",
				"caps.icon.original": "Original color",
				"caps.icon.claude": "Minimal mono",
				"diag.title": "Diagnostics",
				"diag.plugin": "Plugin status",
				"diag.activeAccount": "Active account source and expiry",
				"diag.cooldown": "Cooldown and probe summary",
				"diag.cooldownRemaining": "Remaining",
				"diag.clearCooldown": "Clear cooldown",
				"diag.clearingCooldown": "Clearing…",
				"diag.cooldownCleared": "Account cooldown cleared",
				"diag.cooldownClearFailed": "Failed to clear cooldown",
				"diag.modelLabel": "Model label slot registration",
				"diag.modelLabelOk": "Registered",
				"diag.modelLabelFail": "Registration failed",
				"diag.modelLabelPending": "Waiting for host mount",
				"diag.modelLabelSkipped": "Host slot is single; registration skipped to keep the WorkBuddy badge",
				"diag.pollInterval": "Status refresh interval",
				"diag.pollInterval.1m": "1 minute",
				"diag.pollInterval.5m": "5 minutes",
				"diag.pollInterval.15m": "15 minutes",
				"credits.title": "Doubao quota",
				"credits.openSettings": "Open settings",
				"credits.quickSwitch": "Quick switch account",
				"credits.window.5h": "5 hours",
				"credits.window.7d": "7 days",
				"credits.window.package": "Package",
				"credits.window.monthly": "Monthly",
				"credits.window.other": "Other",
				"credits.unlimited": "Unlimited",
				"credits.exemption": "Exempt",
				"credits.remaining": "Remaining",
				"credits.reset": "Reset",
				"credits.unit.d": "d",
				"credits.unit.h": "h",
				"credits.unit.m": "m",
				"credits.unit.s": "s",
				"turn.credits": "This turn",
				"turn.remaining": "Remaining quota",
				"turn.none": "No quota data for this turn"
			}
		};
		// src/client/index.tsx
		const name = "dsh-connect-doubao-client";
		const inject = ["slots", "locale"];
		const SETTINGS_SECTION_ID = "dsh-connect-doubao";
		const MAIN_PANEL_ID = "dsh-connect-doubao";
		const SETTINGS_NAMESPACE_CANDIDATES = [DOUBAO_SETTINGS_NS, "include:dsh-connect-doubao"];
		function unwrap(value) {
			let current = value;
			for (let i = 0; i < 8 && current && typeof current === "object" && typeof current.get === "function"; i += 1) current = current.get();
			return current;
		}
		function apply(ctx) {
			try {
				ctx.effect(() => ctx.locale.register("settings.doubao", {
					zh: locales.zh,
					en: locales.en
				}), "dsh-connect-doubao: settings copy");
				const t = ctx.locale.bind("settings.doubao");
				const softGet = (key) => ctx.get?.(key);
				ensureStyles();
				const openSettingsSection = () => {
					const navigation = softGet("pluginNavigation");
					if (navigation && typeof navigation.openBundle === "function") try {
						navigation.openBundle("dsh-connect-doubao");
					} catch {}
				};
				const backToConversation = () => {
					const layout = softGet("layout");
					if (layout && typeof layout.selectPanel === "function") layout.selectPanel(null);
				};
				const wantedListeners = /* @__PURE__ */ new Set();
				let sidebarPanelWanted = false;
				const isSidebarPanelWanted = () => sidebarPanelWanted;
				const setSidebarPanelWanted = (next) => {
					if (sidebarPanelWanted === next) return;
					sidebarPanelWanted = next;
					for (const listener of [...wantedListeners]) try {
						listener();
					} catch {}
				};
				let settingsScope;
				const registerSettingsSection = () => {
					try {
						return ctx.slots.inject("settings.section", () => {
							const disposers = [];
							const injectProps = () => settingsScope === void 0 ? {
								t,
								surface: "settings"
							} : {
								t,
								settingsScope,
								surface: "settings"
							};
							disposers.push(ctx.slots.register({
								name: "settings.section",
								id: SETTINGS_SECTION_ID,
								order: 35,
								label: () => t("nav.panel"),
								locale: "settings.doubao",
								inject: injectProps
							}, DoubaoCard));
							try {
								const iconInject = ctx.slots.inject("settings.section.icon", () => {
									const dispose = ctx.slots.register({
										name: "settings.section.icon",
										id: SETTINGS_SECTION_ID,
										locale: "settings.doubao"
									}, (iconProps) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PluginIcon, {
										size: typeof iconProps?.size === "number" ? iconProps.size : 16,
										className: "dsm-doubao-nav-icon",
										style: {
											display: "block",
											opacity: iconProps?.active === false ? .75 : 1
										}
									}));
									disposers.push(dispose);
									return dispose;
								});
								if (typeof iconInject === "function") disposers.push(iconInject);
							} catch (error) {
								console.error("[dsh-connect-doubao] settings nav icon failed to register (page unaffected):", error);
							}
							return () => {
								for (const dispose of disposers) try {
									dispose();
								} catch {}
							};
						});
					} catch (error) {
						console.error("[dsh-connect-doubao] settings section failed to register (host provider unaffected):", error);
						return;
					}
				};
				const registerComposerCredits = () => {
					try {
						return ctx.slots.inject("conversation.input.right", () => ctx.slots.register({
							name: "conversation.input.right",
							id: "dsh-connect-doubao-composer-credits",
							order: 4,
							locale: "settings.doubao",
							inject: () => ({
								t,
								position: "composer",
								...settingsScope === void 0 ? {} : { settingsScope },
								onOpenSettings: openSettingsSection,
								useProjection: (key) => softGet(key)
							})
						}, ComposerCreditsGate));
					} catch (error) {
						console.error("[dsh-connect-doubao] composer credits slot failed to register (host provider unaffected):", error);
						return;
					}
				};
				const registerStatsCredits = () => {
					try {
						return ctx.slots.inject("conversation.composer.dock", () => ctx.slots.register({
							name: "conversation.composer.dock",
							id: "dsh-connect-doubao-stats-credits",
							order: 10,
							locale: "settings.doubao",
							inject: () => ({
								t,
								position: "stats",
								...settingsScope === void 0 ? {} : { settingsScope },
								onOpenSettings: openSettingsSection,
								useProjection: (key) => softGet(key)
							})
						}, ComposerCreditsGate));
					} catch (error) {
						console.error("[dsh-connect-doubao] stats credits slot failed to register (host provider unaffected):", error);
						return;
					}
				};
				const registerTurnCredits = () => {
					try {
						return ctx.slots.inject("conversation.chat.assistant-actions", () => ctx.slots.register({
							name: "conversation.chat.assistant-actions",
							id: "dsh-connect-doubao-turn-credits",
							order: 35,
							locale: "settings.doubao",
							inject: () => ({ t })
						}, DoubaoTurnCredits));
					} catch (error) {
						console.error("[dsh-connect-doubao] turn credits slot failed to register (host provider unaffected):", error);
						return;
					}
				};
				const registerQuotaNotice = () => {
					const decline = () => false;
					try {
						return ctx.slots.inject("shell.quota-notice", () => ctx.slots.register({
							name: "shell.quota-notice",
							locale: "settings.doubao",
							select: decline,
							inject: () => ({ t })
						}, () => null));
					} catch (error) {
						console.error("[dsh-connect-doubao] quota notice slot failed to register (host provider unaffected):", error);
						return;
					}
				};
				const registerModelLabel = () => {
					modelLabelState.askedAt = Date.now();
					return registerDoubaoModelLabel(ctx.slots, DoubaoModelLabel);
				};
				const registerMainPage = () => {
					try {
						return ctx.slots.inject("main", () => ctx.slots.register({
							name: "main",
							key: MAIN_PANEL_ID,
							locale: "settings.doubao",
							inject: () => settingsScope === void 0 ? {
								t,
								surface: "page",
								backToConversation,
								setSidebarPanelWanted
							} : {
								t,
								settingsScope,
								surface: "page",
								backToConversation,
								setSidebarPanelWanted
							}
						}, DoubaoCard));
					} catch (error) {
						console.error("[dsh-connect-doubao] full page failed to register (host provider unaffected):", error);
						return;
					}
				};
				const registerPanelRow = () => {
					const disposers = [];
					try {
						disposers.push(ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
							name: "sidebar.panellist",
							id: MAIN_PANEL_ID,
							order: 2,
							label: () => t("nav.panel"),
							locale: "settings.doubao"
						}, (iconProps) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PluginIcon, {
							className: "dsm-doubao-panel-icon",
							size: typeof iconProps?.size === "number" && iconProps.size > 0 ? iconProps.size : 16
						}))));
					} catch (error) {
						console.error("[dsh-connect-doubao] sidebar panel row failed to register (host provider unaffected):", error);
					}
					return disposers;
				};
				let panelDisposers = [];
				const syncPanelRegistration = () => {
					for (const dispose of panelDisposers) try {
						dispose();
					} catch {}
					panelDisposers = [];
					if (!isSidebarPanelWanted()) return;
					panelDisposers = registerPanelRow();
				};
				const registerAllSlots = () => [
					registerTurnCredits(),
					registerSettingsSection(),
					registerComposerCredits(),
					registerStatsCredits(),
					registerQuotaNotice(),
					(() => {
						const dispose = registerModelLabel();
						modelLabelState.dispose = dispose;
						return dispose;
					})(),
					registerMainPage()
				].filter((dispose) => typeof dispose === "function");
				let liveDisposers = [];
				const rebindSlots = () => {
					for (const dispose of liveDisposers) try {
						dispose();
					} catch {}
					liveDisposers = [];
					modelLabelState.rebinds = (modelLabelState.rebinds ?? 0) + 1;
					liveDisposers = registerAllSlots();
					publishModelLabelState();
					syncPanelRegistration();
				};
				const forms = softGet("configForms");
				const bindSettingsScope = () => {
					if (!forms || typeof forms.whileServed !== "function") {
						settingsScope = forms?.get(DOUBAO_SETTINGS_NS);
						liveDisposers = registerAllSlots();
						syncPanelRegistration();
						return;
					}
					ctx.effect(() => forms.whileServed(SETTINGS_NAMESPACE_CANDIDATES, (served) => {
						const ns = SETTINGS_NAMESPACE_CANDIDATES.find((candidate) => served.has(candidate)) ?? [...served].find((entry) => /doubao/i.test(entry));
						settingsScope = ns === void 0 ? void 0 : forms.get(ns);
						rebindSlots();
						return () => {
							for (const dispose of liveDisposers) try {
								dispose();
							} catch {}
							liveDisposers = [];
							for (const dispose of panelDisposers) try {
								dispose();
							} catch {}
							panelDisposers = [];
						};
					}), "dsh-connect-doubao: settings namespace binding");
					rebindSlots();
				};
				bindSettingsScope();
				ctx.effect(() => {
					wantedListeners.add(syncPanelRegistration);
					return () => {
						wantedListeners.delete(syncPanelRegistration);
					};
				}, "dsh-connect-doubao: sidebar panel opt-in");
				(async () => {
					try {
						const response = await fetch(resolveRequestUrl(`${DOUBAO_USAGE_PATH}?detail=fast`), {
							headers: { accept: "application/json" },
							credentials: "same-origin"
						});
						if (!response.ok) return;
						const body = await response.json();
						if (body?.sidebarPanelEnabled === true) setSidebarPanelWanted(true);
						else if (unwrap(body)?.sidebarPanelEnabled === true) setSidebarPanelWanted(true);
					} catch {}
				})();
			} catch (error) {
				console.error("[dsh-connect-doubao] client card failed to load (host provider unaffected):", error);
			}
		}
		exports.ComposerCreditsGate = ComposerCreditsGate;
		exports.DOUBAO_PROVIDER = DOUBAO_PROVIDER;
		exports.DOUBAO_PROVIDER_DISPLAY_NAME = DOUBAO_PROVIDER_DISPLAY_NAME;
		exports.DOUBAO_PROVIDER_IDS = DOUBAO_PROVIDER_IDS;
		exports.DoubaoCard = DoubaoCard;
		exports.DoubaoModelLabel = DoubaoModelLabel;
		exports.DoubaoTurnCredits = DoubaoTurnCredits;
		exports.MODEL_LABEL_PRIORITY = MODEL_LABEL_PRIORITY;
		exports.PluginIcon = PluginIcon;
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		exports.resolveRequestUrl = resolveRequestUrl;
		return module.exports;
	}
});
