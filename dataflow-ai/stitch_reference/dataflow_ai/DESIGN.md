---
name: DataFlow AI
colors:
  surface: '#f8f9ff'
  surface-dim: '#ccdbf4'
  surface-bright: '#f8f9ff'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#eff4ff'
  surface-container: '#e6eeff'
  surface-container-high: '#dde9ff'
  surface-container-highest: '#d5e3fd'
  on-surface: '#0d1c2f'
  on-surface-variant: '#464555'
  inverse-surface: '#233144'
  inverse-on-surface: '#ebf1ff'
  outline: '#777587'
  outline-variant: '#c7c4d8'
  surface-tint: '#4d44e3'
  primary: '#3525cd'
  on-primary: '#ffffff'
  primary-container: '#4f46e5'
  on-primary-container: '#dad7ff'
  inverse-primary: '#c3c0ff'
  secondary: '#006a61'
  on-secondary: '#ffffff'
  secondary-container: '#86f2e4'
  on-secondary-container: '#006f66'
  tertiary: '#41485a'
  on-tertiary: '#ffffff'
  tertiary-container: '#586073'
  on-tertiary-container: '#d3dbf1'
  error: '#ba1a1a'
  on-error: '#ffffff'
  error-container: '#ffdad6'
  on-error-container: '#93000a'
  primary-fixed: '#e2dfff'
  primary-fixed-dim: '#c3c0ff'
  on-primary-fixed: '#0f0069'
  on-primary-fixed-variant: '#3323cc'
  secondary-fixed: '#89f5e7'
  secondary-fixed-dim: '#6bd8cb'
  on-secondary-fixed: '#00201d'
  on-secondary-fixed-variant: '#005049'
  tertiary-fixed: '#dbe2f9'
  tertiary-fixed-dim: '#bfc6dc'
  on-tertiary-fixed: '#141b2c'
  on-tertiary-fixed-variant: '#3f4759'
  background: '#f8f9ff'
  on-background: '#0d1c2f'
  surface-variant: '#d5e3fd'
typography:
  headline-xl:
    fontFamily: Inter
    fontSize: 32px
    fontWeight: '700'
    lineHeight: 40px
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: '600'
    lineHeight: 32px
    letterSpacing: -0.015em
  headline-md:
    fontFamily: Inter
    fontSize: 20px
    fontWeight: '600'
    lineHeight: 28px
    letterSpacing: -0.01em
  headline-sm:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: '600'
    lineHeight: 24px
    letterSpacing: -0.005em
  body-lg:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: '400'
    lineHeight: 24px
  body-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: '400'
    lineHeight: 20px
  body-sm:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: '400'
    lineHeight: 16px
  label-md:
    fontFamily: Inter
    fontSize: 12px
    fontWeight: '600'
    lineHeight: 16px
    letterSpacing: 0.04em
  label-sm:
    fontFamily: Inter
    fontSize: 11px
    fontWeight: '500'
    lineHeight: 14px
    letterSpacing: 0.02em
  metric-display:
    fontFamily: Inter
    fontSize: 28px
    fontWeight: '700'
    lineHeight: 32px
    letterSpacing: -0.02em
  code-mono:
    fontFamily: JetBrains Mono
    fontSize: 12px
    fontWeight: '400'
    lineHeight: 18px
rounded:
  sm: 0.25rem
  DEFAULT: 0.5rem
  md: 0.75rem
  lg: 1rem
  xl: 1.5rem
  full: 9999px
spacing:
  gutter: 1rem
  gutter-dense: 0.5rem
  margin: 1.5rem
  margin-collapsed: 0.75rem
  space-xs: 0.25rem
  space-sm: 0.5rem
  space-md: 0.75rem
  space-lg: 1rem
  space-xl: 1.5rem
---

## Brand & Style

The design system establishes a high-density, mission-critical workspace tailored for data engineers, analytics architects, and executive decision-makers. The visual narrative combines the architectural precision of developer-first tooling (inspired by Databricks and cloud infrastructure consoles) with the clarity and executive polish of modern BI platforms like Metabase and Power BI.

The design language balances **Corporate Modernism** with **Analytical Functionalism**:
- **Utilitarian Elegance**: Visual decorative weight is stripped back to prioritize throughput, low cognitive strain during marathon working sessions, and instant scanability of complex data transformations.
- **Architectural Clarity**: The workspace relies on structured paneling, crisp delineation of execution pipelines, and distinct surface tiers rather than heavy visual ornamentation.
- **Calculated Energy**: Vivid functional accents (indigo computation paths, operational teal transformations, and strict semantic indicators) punctuate a tranquil slate canvas, signaling system vitality, streaming states, and data hygiene.

## Colors

The palette is engineered around high contrast, operational legibility, and sustained desktop ergonomics. While the default workspace operates in crisp light mode, deep slate neutrals anchor structural chrome (navigation rails, canvas toolbars, code panels).

### Primary & Functional Accents
- **Primary Indigo (`#4F46E5`)**: Applied to decisive call-to-actions, active flow branches, pipeline execution triggers, and selected canvas nodes.
- **Secondary Teal (`#0D9488`)**: Denotes real-time stream status, successful ingestion steps, automated transformations, and secondary metrics.
- **Deep Navy Anchor (`#101828`)**: Serves as the primary typography baseline and structural framing anchor.

### Neutral & Surface Hierarchy
- **Canvas Base (`#F8FAFC`)**: The default background for high-density dashboards, canvas work areas, and table views.
- **Surface Elevation (`#FFFFFF`)**: Pure white containers for data cards, modal drawers, and interactive inspection panels.
- **Structural Outlines (`#E2E8F0`)**: Hairline borders defining table grids, split-screen panels, and metric dividers.
- **Muted Slate (`#334155`) & Mid Slate (`#64748B`)**: Secondary text, column headers, meta-information, and inactive node edges.

### Status Indicators
- **Success (`#10B981`)**: Pipeline healthy, sync complete, validation passed.
- **Warning (`#F59E0B`)**: Schema drift, rate-limiting warnings, degraded latency.
- **Danger (`#EF4444`)**: Ingestion failure, broken dependencies, schema syntax violation.

## Typography

The typography is built entirely on **Inter** to ensure micro-legibility within dense tabular matrices and node graph configurations, paired with **JetBrains Mono** for SQL, JSON payloads, and execution logs.

- **Tabular Figures**: Force `font-feature-settings: "tnum" 1` across all KPI metric cards, data tables, and run times to eliminate horizontal layout jitter when values refresh.
- **Hierarchy Rules**: 
  - `label-md` and `label-sm` are strictly set in uppercase or structured title case for column headers, badge chips, and canvas port labels.
  - `metric-display` is dedicated to top-level analytics summaries, paired with delta indicators.
  - Monospaced typography is reserved for column data types, SQL query bars, cron triggers, and execution error traces.

## Layout & Spacing

The design system employs a **flexible, multi-pane workbench layout** optimized for high-resolution desktop environments (1440px to 4K displays), featuring progressive collapse down to tablet monitors.

### Workspace Shell & Grid
- **App Shell Architecture**:
  - Global Command Rail: 64px fixed left vertical rail for primary platform routing.
  - Contextual Inspector / Tree Drawer: 240px to 320px collapsible secondary navigation panel for pipeline trees and catalog schemas.
  - Interactive Canvas / Dashboard Grid: 12-column dynamic fluid grid for analytical dashboards, switching to an infinite directional pan/zoom layout when working in ETL Pipeline Node view.
- **Density Modes**:
  - **Standard Grid**: `gutter` (1rem / 16px) and `margin` (1.5rem / 24px) for executive dashboards, data catalog views, and report generators.
  - **Compact Matrix**: `gutter-dense` (0.5rem / 8px) for tabular ETL run logs, pipeline lineage inspection, and SQL formula consoles.

### Breakpoints & Responsive Behavior
- **Desktop Wide (≥1440px)**: Three-pane layout active (Rail, Tree, Full Workspace Canvas with persistent property inspector).
- **Desktop Standard (1024px – 1439px)**: Right property inspector collapses into an overlay flyout; dashboard grid shifts to 8 columns.
- **Tablet / Split Screen (<1024px)**: Secondary navigation collapses into an off-canvas drawer; metric cards wrap to 2 columns; data tables enforce horizontal freeze on primary identity columns.

## Elevation & Depth

This system avoids expressive blur or dramatic lighting in favor of sharp, functional depth that maintains crisp contrast under prolonged usage.

### Surface Tiers
- **Tier 0 (Workbench Ground, `#F8FAFC`)**: Base canvas for dashboards and background for interactive pipeline workflows.
- **Tier 1 (Cards & Data Tables, `#FFFFFF`)**: Outlined by a crisp `1px solid #E2E8F0`. Elevation is conveyed via a razor-sharp ambient foundation: `box-shadow: 0 1px 3px 0 rgba(16, 24, 40, 0.06), 0 1px 2px -1px rgba(16, 24, 40, 0.04)`.
- **Tier 2 (Popovers, Flyout Drawers, Context Menus)**: Elevated above the canvas with a focused operational shadow: `box-shadow: 0 10px 15px -3px rgba(16, 24, 40, 0.08), 0 4px 6px -4px rgba(16, 24, 40, 0.04)`, bordered by `1px solid #CBD5E1`.
- **Tier 3 (Pipeline Drag Nodes & Modal Overlays)**: High-priority focus state: `box-shadow: 0 20px 25px -5px rgba(16, 24, 40, 0.1), 0 8px 10px -6px rgba(16, 24, 40, 0.06)`.

### Border Integrity
Every container relies primarily on `1px solid #E2E8F0` rather than shadow offset to establish spatial boundaries. On interactive hover, card borders transition cleanly to `#CBD5E1` without expanding or shifting layout geometry.

## Shapes

The design system maintains a structured, refined geometry (`roundedness: 2`) that prevents the UI from appearing toy-like while avoiding the harshness of zero-radius brutality.

- **Inputs, Buttons, and Standard Chips**: `0.5rem` (8px) corner radius.
- **Cards, Table Shells, and Canvas Nodes**: `rounded-lg` (1rem / 16px) outer boundary; internal nested elements maintain `0.5rem` (8px) to guarantee proportional corner harmony.
- **Status Pills & Execution Indicators**: Fully rounded pill curves (`9999px`) to immediately visually differentiate dynamic operational status from static interactive elements.
- **Node Connectors & Ports**: Crisp circular ports (12px diameter) positioned along card axes for linking node inputs and outputs.

## Components

### Buttons & Actions
- **Primary Action**: Solid `#4F46E5` background, `#FFFFFF` text, subtle inset shadow on active press. Hover state lifts to `#4338CA`.
- **Secondary Action**: White `#FFFFFF` background with `1px solid #E2E8F0`, `#334155` text. Hover shifts to `#F8FAFC` background and `#0F172A` text.
- **Destructive Action**: Transparent base with `1px solid #FECACA`, text `#EF4444`. Hover elevates to solid `#EF4444` with white text.
- **Icon Utility Buttons**: 32x32px square footprints with `roundedness: 1` or `2` for graph controls (pan, zoom-to-fit, snap-to-grid).

### Data Tables
- **Header Structure**: Background `#F8FAFC`, uppercase `label-sm` font, bottom border `1px solid #E2E8F0`, padding `8px 16px`. Supports instant sort markers and filter popovers.
- **Cell Geometry**: Row height fixed at 40px for compact or 48px for standard. Numbers use `code-mono` or `Inter` with tabular figures.
- **Hover & Selection**: Row hover transitions to `#F1F5F9`; selected rows introduce a `2px` left border in `#4F46E5` with `#EEF2FF` tint.

### KPI Metric Cards
- **Composition**: White container with `1px solid #E2E8F0`. Top row contains the metric label and optional micro-sparkline or status indicator. Center row displays the bold `metric-display` figure. Bottom row features a comparative badge (e.g., emerald pill showing `+12.4% vs last run`) and meta time stamp.

### ETL Pipeline Nodes (Flow Cards)
- **Node Shell**: White `#FFFFFF` body, minimum width 240px, rounded corners (`8px`), framed by `1px solid #E2E8F0`. 
- **Header Band**: Left-aligned icon matching the ingestion type (Postgres, S3, Snowflake, Kafka), followed by the step name and a status dot.
- **Execution State**:
  - Running: `#4F46E5` pulse outline with active spinner.
  - Successful: `#0D9488` badge indicator with throughput statistics (e.g., `45k rows/s`).
  - Failed: `#EF4444` border highlight with direct click-to-trace link.
- **Connection Handles**: Input ports on the left, output ports on the right, rendering a magnetic snap animation when dragging bezier paths.

### Input Fields & Search Bars
- **Style**: Height 36px, `0.5rem` radius, white background, `1px solid #CBD5E1`.
- **Focus**: Transitions to `border-color: #4F46E5` paired with a concentric `3px` focus ring (`rgba(79, 70, 229, 0.15)`).
- **Search Command Bar**: Features a persistent keyboard shortcut badge (`⌘K`) anchored to the right edge.

### Status Chips & Badges
- **Style**: Compact padding (`2px 8px`), `11px` font size, bold tracking.
- **Tokens**:
  - Running / In-Flight: Background `#EEF2FF`, Text `#4F46E5`.
  - Transformed: Background `#CCFBF1`, Text `#0D9488`.
  - Healthy: Background `#D1FAE5`, Text `#065F46`.
  - Failed: Background `#FEE2E2`, Text `#991B1B`.