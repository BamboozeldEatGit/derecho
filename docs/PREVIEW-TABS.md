# Preview Tabs — Five Independent Staging Buses (M/E / ME Buses)

## 1. The Problem It Solves

In standard OBS Studio Mode (and in a single-bus vMix workflow), you get exactly **one Preview bus and one Program (Live) bus**. That creates a hard constraint for live sports and broadcast production:

> You are halfway through building a complex scene or typing out a lower third in Preview, and breaking action happens — a fast break in basketball, a sudden Tornado Warning, a last-minute lineup change. You must either **lose your unfinished work** to switch scenes immediately, or **rush an incomplete graphic onto the live feed**.

There is no safe place to stage a "next" look while keeping the current look pristine, and there is no way to prepare multiple independent looks in parallel.

## 2. The Solution: Five Preview Tabs

The Overlay Controller adds **five completely independent, color-coded staging buses** (preview tabs) next to the preview area:

| Tab | Color | Purpose |
|-----|-------|---------|
| **Preview Green** | Emerald | General staging / primary look |
| **Preview Yellow** | Amber | Caution / secondary look |
| **Preview Blue** | Blue | Replays / third look |
| **Preview Purple** | Violet | Graphics / fourth look |
| **Preview Red** | Rose | Emergency / breaking-news look |

Each tab is a **stateful staging environment**. Clicking between tabs is zero-loss: Preview Yellow stays exactly where you left it while you fire an urgent layout from Preview Green.

### What each tab holds independently

- **Scene selection** — which overlays are enabled/staged in that bus
- **Component tree** — the overlay instances and their stacking/priority
- **Video slot assignments** — offsets (X/Y) per overlay
- **Prop values** — every text, color, score, timer, toggle, and button value
- **Next-source target** — the vMix input / OBS scene this bus will transition to

Nothing in a tab reaches the live output until **you explicitly trigger that tab's transition**.

---

## 3. Staged Prop Isolation (Anti-Typo Buffer)

Unlike standard OBS browser sources — where changing a prop or a URL updates the live feed immediately — the wrapper holds **all prop changes inside the specific preview tab's state**.

- Type a new score, change a team name, adjust a color → only that tab's preview updates.
- The live `PROGRAM` feed is untouched.
- No typos, no half-finished graphics, no accidental live updates.

When you are satisfied, click **TRANSITION <Color>** on that tab. Only then does the tab's staged overlays and props get stitched onto the live broadcast.

---

## 4. Code-Defined Transitions & Stitching

When you transition a specific preview tab to live, the React wrapper executes the **entrance, exit, and morph animations** defined in code for every overlay and video slot inside that tab:

- **Entering** overlays play their reveal animation (`animation.enter` ms).
- **Leaving** overlays play their exit animation (`animation.leave` ms).
- **Retained** props (e.g. `retainPropsDuringTransition` on the Game Timer) carry over smoothly instead of resetting.

The new state is cleanly stitched onto the live broadcast as a single atomic change — the live bus atomically adopts the tab's overlays and `liveOverlayProps`, so viewers see one clean cut or transition, not a series of individual prop pops.

---

## 5. Equivalence to Hardware Broadcast Switchers

This workflow is the software equivalent of what professional television production calls **M/Es (Mix/Effects buses)** or **Preset Banks** on hardware switchers like the Ross Carbonite or Grass Valley.

| Hardware concept | Overlay Controller equivalent |
|------------------|------------------------------|
| M/E bus | Preview Tab (Green / Yellow / Blue / Purple / Red) |
| Preset bank | A tab's full staged state (overlays + props + next-source) |
| Transition to program | Clicking TRANITION <Color> on a tab |
| Independent preview per M/E | Each tab isolates its own preview |
| Single operator, parallel looks | One operator preps 5 looks simultaneously; AI broadcast team can assign a tab per camera/angle |

A single operator — or an AI broadcast team — gets **full parallel production capabilities** without needing dedicated hardware switchers.

---

## 6. How to Use It

### Step 1 — Select a tab
Click one of the five color-coded tabs in the **Preview Buses (M/E)** bar (left of the PREVIEW pane on the Controls page). The tab's name and color indicate which bus you are staging.

### Step 2 — Stage overlays
The Staging Panel for the active tab lists every overlay. Enable the ones you want for this look. Each overlay shows:
- A thumbnail
- ON/OFF toggle (staged only in this tab)
- Prop editor (text, colors, numbers, booleans, buttons)
- Offset X/Y controls for fine positioning

### Step 3 — Set the next source
In the **Next source** row at the bottom of the staging panel, pick the vMix input or OBS scene this tab should transition to. The tab stores this independently.

### Step 4 — Transition to live
Click **TRANSITION <Color>**. That tab's staged overlays, props, and next-source are pushed to the live bus. The other four tabs are completely untouched.

### Step 5 — Switch contexts with zero loss
Click a different tab. Everything you built in the previous tab is preserved exactly. Come back later and it is exactly where you left it.

---

## 7. Architecture

### State model (`lib/store.ts`)

Each preview tab is a `PreviewTabState`:

```ts
export interface PreviewTabState {
  id: string;            // "green" | "yellow" | "blue" | "purple" | "red"
  name: string;          // e.g. "Preview Green"
  color: string;         // tailwind color class
  overlays: OverlayState[];   // overlays staged in this tab
  overlayProps: Record<string, Record<string, any>>; // props for this tab
  nextSourceKey: string | null; // scene/input this tab transitions to
}
```

The app state holds:

```ts
previewTabs: Record<string, PreviewTabState>; // all five buses
activePreviewTab: string;                      // currently selected bus
```

### Key store methods

| Method | What it does |
|--------|--------------|
| `setActivePreviewTab(tabId)` | Switches the active bus; mirrors that tab's overlays/props into the global preview bus so the previewout browser source shows it |
| `setTabOverlayProp(tabId, overlayId, key, value)` | Stages a prop change inside one tab only (not live) |
| `setTabOverlayEnabled(tabId, overlayId, enabled)` | Toggles an overlay inside one tab |
| `setTabOverlayOffset(tabId, overlayId, x, y)` | Sets an overlay's position inside one tab |
| `setTabNextSourceKey(tabId, key)` | Sets the next-source target for one tab |
| `transitionTabToLive(tabId, source, disableAnimation)` | Pushes one tab's staged state onto the live bus (other tabs untouched) |
| `previewTabInputOverlayConfig(tabId, inputKey)` | Stages an input overlay config into one tab |
| `applyTabInputOverlayConfig(tabId, inputKey)` | Stages + transitions one tab to live |

### Components (`components/preview-tabs/`)

| Component | Role |
|-----------|------|
| `TabBar.tsx` | The color-coded 5-tab bar; clicking switches the active bus |
| `StagingPanel.tsx` | Per-tab overlay staging: toggles, props, offsets, next-source, transition button |
| `index.tsx` | Combines TabBar + StagingPanel; provides SSR-safe `getServerSnapshot` |

### Integration (`app/controls/page.tsx`)

The operator page shows the tabs as the **Preview bus** row under the scenes: pick a tab, switch overlays on in it (`setTabOverlayEnabled`, props with `setTabOverlayProp`, offsets with `setTabOverlayOffset`), check PREVIEW, then TRANSITION. Overlay keyboard shortcuts act on the active tab the same way. (The `PreviewTabs` component is still in `components/preview-tabs/`.) The global `transitionToLive()` (used by the main TRANSITION button) operates on the **active** tab, preserving backward compatibility.

### Preview output (`app/previewout/page.tsx`)

The previewout browser source renders `state.preview` + `state.previewOverlayProps`, which are mirrored from the active tab. So the OBS/vMix browser source always shows exactly what is staged in the selected preview tab.

---

## 8. Persistence

All five tabs, their overlays, props, offsets, next-source keys, and the active tab selection are persisted to `localStorage` under `vmix-ov-state-v2`. Reloading the page restores every bus exactly as you left it.

---

## 9. Backward Compatibility

The original single-bus behavior is preserved:
- The legacy `preview` / `previewOverlayProps` fields continue to work.
- The main **TRANSITION** button on Controls transitions the active tab (defaults to Green).
- All existing overlays, keybinds, input overlay configs, and OBS/vMix integrations keep working unchanged.
