/** Scoped client styles. One singleton <style> tag, host theme variables only. */

const STYLE_ID = 'dsm-doubao-styles'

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
`

/** Inject the scoped stylesheet once, no matter how many slots mount. */
export function ensureStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}

export const STYLE_ID_VALUE = STYLE_ID
export default CSS
