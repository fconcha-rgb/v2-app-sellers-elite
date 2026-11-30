import {
fetchProspects,
fetchSellers,
upsertProspect,
updateProspectStatus,
upsertSeller,
deleteSellerDB,
fetchKamsCupos,
upsertKamCupo,
deleteKamCupo,
fetchCategorias,
insertCategoria,
deleteCategoria,
fetchPricingConfig,
fetchBillingPeriods,
fetchBillingLines,
supabase,
} from './api';
import { AuthGate, useAuth } from './Auth';
import { notifySellerEvent, triggerMonthlyBillingReport } from './lib/notifications';
import { useEffect, useMemo, useRef, useState, useCallback, memo, type ReactNode } from 'react';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell, PieChart, Pie, LabelList } from 'recharts';
import { C, CSS_STYLES, FONT_FAMILY, fmt, fmtFull } from './theme';
import { downloadCSV } from './lib/csv';
import {
computeMulticuenta,
getPctForPosition,
mapPricingConfig,
mapPricingOverride,
toPricingOverride,
DEFAULT_PRICING,
type PricingConfig,
} from './lib/multicuenta';
import {
billingLineFromRow,
canClosePeriod,
closedPeriodInfoFromRow,
computeMonthCharge,
isValidSellerId,
membershipNumber,
nextMembershipSid,
normalizeSellerId,
parseCustomDctos,
type BillingContext,
type BillingLine,
type ClosedPeriodInfo,
type MonthCharge,
} from '../supabase/functions/_shared/billing.ts';
import {
businessDateOf,
buildViewWindow,
clampSelection,
compareYearMonth,
collectSellerDataMonths,
formatMonthTitle,
getAvailableYears,
parseYearMonth,
periodFileName,
serializeYearMonth,
windowMonthLabels,
type PeriodSelection,
type YearMonth,
} from './lib/period.ts';
import {
MONTH_STATUS_LABEL,
buildDetailGroups,
buildLedger,
countMonthsByStatus,
detailCsvTable,
getFocusMonth,
monthlyTotalsBy,
revenueBy,
summarizeLedger,
summaryCsvTable,
type ClosedPeriod,
type DetailGroup,
type DetailRow,
type MonthStatus,
type StatusBreakdown,
} from './lib/ledger.ts';
import { useToday } from './lib/useToday.ts';
import {
CATEGORIAS_BASE,
NOMBRE_CATEGORIA_MAX,
categoriaEnUso,
describirUsoCategoria,
filasCategorias,
mensajeErrorCategoria,
nombresCategorias,
normalizarNombreCategoria,
problemaNuevaCategoria,
siguienteOrden,
usoDeCategoria,
type CategoriaRow,
} from './lib/categorias.ts';
import {
kamCollision,
membershipsOf,
newMembershipProblem,
sellerAccessEvent,
sellersByAggregateStatus,
uniqueSellerCount,
} from './lib/membresias.ts';
import AdminTab from './AdminTab';
import AvisosTeams from './AvisosTeams';
import HoldingsAdmin from './HoldingsAdmin';
import CuposPanel from './CuposPanel';
import PeriodBar, { SegmentedToggle } from './PeriodBar';
import CobrosDetailTable, { type MonthColumn } from './CobrosDetailTable';
/* ──────────────────────────────────────────────────────────────
TYPES
────────────────────────────────────────────────────────────── */
type ProspectStage = 'Prospectos' | 'Contactados' | 'Interesados' | 'No Interesado' | 'Cerrados';
type SellerStatus = 'Iniciado' | 'Pausa' | 'Fuga';
type SellerPlan = 'Full' | 'Premium' | 'Basico';
type ChartMode = 'monthly' | 'cumulative';
type Tab = 'dashboard' | 'sellers' | 'admin';
type AdminSection = 'cupos' | 'pricing' | 'holdings' | 'avisos';
type SortDir = 'asc' | 'desc';
type SortConfig = { key: string; dir: SortDir };
// Categorias (gerencias): viven en la tabla `categorias` y se agregan desde
// Admin › Cupos y KAMs › gestionar categorías. CATEGORIAS_BASE es solo el respaldo
// si la tabla no responde. Dentro del componente se usa siempre `categorias`.
type Categoria = string;
type Prospect = {
id: string;
s: string;
st: ProspectStage;
t: string;
c: Categoria;
n: string;
m: string;
tel: string;
note: string;
};
type CustomDctos = Record<string, number>;
type Seller = {
sec: Categoria;

kam: string;
seller: string;
/** llave de la fila (membresia): el Seller ID, o '<Seller ID>-2' en una 2ª membresia */
sid: string;
/** Seller ID real de Falabella */
sellerId: string;
cont: string;
mail: string;
status: SellerStatus;
tipo: SellerPlan;
tarifa: number;
fContrato: string;
fTermino: string;
dcto: number;
min: number;
customDctos: CustomDctos;
esMulticuenta: boolean;
principalSid: string;
pricingOverride: PricingConfig | null;
};
// Nuevo modelo: 1 fila por (gerencia, KAM) con su cupo total propio.
// Los "usados" se calculan dinamicamente desde la tabla sellers.
type KamCupo = { id: string; gerencia: Categoria; kam: string; cupoTotal: number };
type Modal =
| null
| { type: 'addProspect' }
| { type: 'editProspect' }
| { type: 'close'; data: Prospect }
| { type: 'addSeller' }
| { type: 'editSeller' }
| { type: 'editCupos' }
| { type: 'manageKams' }
| { type: 'manageCategorias' }
| { type: 'editMonthCharge'; data: { seller: Seller; ym: YearMonth } }
| { type: 'billingReport' };
type Toast = null | { msg: string; ok: boolean };
/* ──────────────────────────────────────────────────────────────
CONSTS
────────────────────────────────────────────────────────────── */

/* Archivos de logo que se intentan cargar desde /public, en orden. Sube el
   tuyo con cualquiera de estos nombres y aparece solo (en Vercel los nombres
   distinguen mayusculas de minusculas). */
const LOGO_CANDIDATES = [
'/logo-sellers-elite.png',
'/logo-sellers-elite.svg',
'/logo-sellers-elite.jpg',
'/logo.png',
'/logo.svg',
'/falabella.png',
'/falabella.svg',
];
// Acceso al tab Admin y al boton "Forzar envio": SOLO estos correos.
// Para dar acceso a alguien mas, agrega su email a esta lista. Para que tambien pueda
// editar los Avisos a Teams, agregalo ademas a la tabla se_privado.admins en Supabase.
const ADMIN_EMAILS = [
  'fconcha@falabella.cl',
].map(e => e.toLowerCase());

const KAM_POR_CATEGORIA: Record<Categoria, string> = {
Electro: 'Rosario Fernandez',
'Muebles/Hogar': 'Francisca Dinen',
'Cat Dig': 'Trinidad Santa Maria',
Moda: 'Maria Paz Fuentes',
'Belleza/Calzado': 'Macarena Meneses',
};
const STAGES: ProspectStage[] = ['Prospectos', 'Contactados', 'Interesados', 'No Interesado', 'Cerrados'];
const ACTIVE_STAGES: ProspectStage[] = ['Prospectos', 'Contactados', 'Interesados'];
const PLAN_TYPES: SellerPlan[] = ['Full', 'Premium', 'Basico'];

// Paleta C: ahora importada desde ./theme (tokens Falabella DS consolidados).
const SC: Record<ProspectStage, string> = {
Prospectos: C.secondary,
Contactados: C.tertiary,
Interesados: C.warning,
'No Interesado': C.danger,
Cerrados: C.primary,
};
const PLAN_COLORS: Record<SellerPlan, string> = { Full: C.primary, Premium: C.purple, Basico: C.basico };
const PLAN_COLORS_LIGHT: Record<SellerPlan, string> = {
Full: '#C6E9AD',
Premium: '#CBD4EC',
Basico: '#EDCDD2',
};
/* Opacidad de las barras de meses calculados (actual / pasado sin cierre):
   entre el solido de Real y el tono claro de Proyeccion. */
const COMPUTED_BAR_OPACITY = 0.55;
// fmt / fmtFull: importados desde ./theme (formato es-CL: miles con punto, coma decimal).
const stC = (s: SellerStatus) => (s === 'Fuga' ? C.danger : s === 'Pausa' ? C.warning : C.primary);
const planC = (p: SellerPlan) => PLAN_COLORS[p] || C.secondary;
const barFill = (plan: SellerPlan, status: MonthStatus) => (status === 'forecast' ? PLAN_COLORS_LIGHT[plan] : PLAN_COLORS[plan]);
const barOpacity = (status: MonthStatus) => (status === 'current' || status === 'estimated' ? COMPUTED_BAR_OPACITY : 1);
/* Desglose de un total por estado de sus meses: "real $8M · actual $1M · proy. $3M". */
const BREAKDOWN_PARTS: [MonthStatus, string][] = [
['closed', 'real'],
['current', 'actual'],
['estimated', 'est.'],
['forecast', 'proy.'],
];
const breakdownText = (b: StatusBreakdown) =>
BREAKDOWN_PARTS.filter(([k]) => b[k] > 0)
.map(([k, l]) => l + ' ' + fmt(b[k]))
.join(' · ');
const monthStatusTitle = (status: MonthStatus, closed: ClosedPeriodInfo | null): string => {
if (status === 'closed' && closed)
return 'Real · cerrado el ' + businessDateOf(closed.closedAt) + (closed.closedBy ? ' por ' + closed.closedBy : '');
if (status === 'current') return 'Actual · mes en curso, calculado con las condiciones vigentes';
if (status === 'estimated') return 'Estimado · mes pasado sin cierre: recalculado con las condiciones actuales';
return 'Proyección · calculada con las condiciones vigentes';
};
const kpiSub = (text: string) => <span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>{text}</span>;
/* ──────────────────────────────────────────────────────────────
MAPPERS
────────────────────────────────────────────────────────────── */
const mapProspect = (r: any): Prospect => ({
id: String(r.id ?? ''),
s: String(r.seller ?? ''),
st: (r.status as ProspectStage) ?? 'Prospectos',
t: String(r.tipo ?? ''),
c: (r.categoria as Categoria) ?? CATEGORIAS_BASE[0],
n: String(r.nombre ?? ''),
m: String(r.mail ?? ''),
tel: String(r.tel ?? ''),
note: String(r.note ?? ''),
});
const mapSeller = (r: any): Seller => {
const cd: CustomDctos = parseCustomDctos(r.custom_dctos);
return {
sec: (r.seccion as Categoria) ?? CATEGORIAS_BASE[0],
kam: String(r.kam ?? '-'),
seller: String(r.seller ?? ''),
sid: String(r.sid ?? ''),
sellerId: normalizeSellerId(r.seller_id) || normalizeSellerId(r.sid),
cont: String(r.contacto ?? ''),
mail: String(r.mail ?? ''),
status: (r.status as SellerStatus) ?? 'Iniciado',
tipo: (r.tipo as SellerPlan) ?? 'Full',

tarifa: Number(r.tarifa ?? 0),
fContrato: String(r.f_contrato ?? ''),
fTermino: String(r.f_termino ?? ''),
dcto: Number(r.dcto ?? 0),
min: Number(r.min_meses ?? 0),
customDctos: cd,
esMulticuenta: !!r.es_multicuenta,
principalSid: r.principal_sid ? String(r.principal_sid) : '',
pricingOverride: mapPricingOverride(r.pricing_override),
};
};
const mapKamCupo = (r: any): KamCupo => ({
id: String(r.id ?? ''),
gerencia: (r.gerencia as Categoria) ?? CATEGORIAS_BASE[0],
kam: String(r.kam_nombre ?? ''),
cupoTotal: Number(r.cupo_total ?? 12),
});
const sortData = <T,>(data: T[], config: SortConfig): T[] =>
data.slice().sort((a: any, b: any) => {
var va = a[config.key];
var vb = b[config.key];
if (va == null) va = '';
if (vb == null) vb = '';
if (va === '' && vb !== '') return 1;
if (vb === '' && va !== '') return -1;
if (va === '' && vb === '') return 0;
var isDate = typeof va === 'string' && va.length >= 10 && va[4] === '-' && va[7] === '-';
if (isDate) {
return config.dir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
}
if (typeof va === 'number' && typeof vb === 'number') return config.dir === 'asc' ? va - vb : vb - va;
if (typeof va === 'string') va = va.toLowerCase();
if (typeof vb === 'string') vb = vb.toLowerCase();
if (va < vb) return config.dir === 'asc' ? -1 : 1;
if (va > vb) return config.dir === 'asc' ? 1 : -1;
return 0;
});
/* ──────────────────────────────────────────────────────────────
UI COMPONENTS
────────────────────────────────────────────────────────────── */
const FormField = memo(function FormField(props: {
label: string;
value: string;
onChange: (v: string) => void;
type?: string;
opts?: readonly string[] | string[];
w?: string;
hasError?: boolean;
readOnly?: boolean;
}) {

const borderColor = props.hasError ? C.danger : C.border;
const labelColor = props.hasError ? C.danger : C.textMuted;
return (
<div style={{ flex: props.w || '1 1 200px' }}>
<label
style={{
fontSize: 11,
color: labelColor,
display: 'block',
marginBottom: 4,
fontWeight: 600,
letterSpacing: '0.3px',
textTransform: 'uppercase',
}}
>
{props.label}
</label>
{props.opts ? (
<select
value={props.value}
onChange={(e) => props.onChange(e.target.value)}
style={{
width: '100%',
background: '#fff',
border: '1.5px solid ' + borderColor,
color: C.text,
padding: '9px 12px',
borderRadius: 8,
fontSize: 13,
}}
>
<option value="" disabled hidden>
{props.label}
</option>
{props.opts.map((o) => (
<option key={o} value={o}>
{o}
</option>
))}
</select>
) : (
<input
type={props.type || 'text'}
value={props.value}
readOnly={props.readOnly}
onChange={(e) => props.onChange(e.target.value)}
style={{

width: '100%',
boxSizing: 'border-box',
background: props.readOnly ? C.bgAlt : '#fff',
border: '1.5px solid ' + borderColor,
color: C.text,
padding: '9px 12px',
borderRadius: 8,
fontSize: 13,
}}
placeholder={props.label}
/>
)}
</div>
);
});
const Pill = (props: { color: string; children: ReactNode }) => (
<span
style={{
padding: '3px 10px',
borderRadius: 20,
fontSize: 11,
fontWeight: 700,
display: 'inline-block',
background: props.color + '15',
color: props.color,
}}
>
{props.children}
</span>
);
const KpiCard = (props: { label: string; value: string | number; color: string; sub?: ReactNode }) => (
<div
style={{
background: C.bgCard,
borderRadius: 12,
padding: '14px 16px',
flex: '1 1 165px',
minWidth: 158,
borderLeft: '4px solid ' + props.color,
boxShadow: '0 1px 3px rgba(0,0,0,.05)',
border: '1px solid ' + C.borderLight,
}}
>
<div
style={{
fontSize: 10,

color: C.textMuted,
textTransform: 'uppercase',
letterSpacing: '.6px',
fontWeight: 700,
marginBottom: 6,
}}
>
{props.label}
</div>
<div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 3 }}>
<div style={{ fontSize: 24, fontWeight: 800, color: props.color, lineHeight: 1.05, whiteSpace: 'nowrap' }}>{props.value}</div>
{props.sub}
</div>
</div>
);
/* Tag de multicuenta: principal (★ + nº de cuentas) o secundaria (posicion,
   % y a que cuenta esta asociada). Compacto, con tooltip para el detalle. */
const McTag = (props: {
info: { pos: number | null; pct: number | null; esPrincipalDesignada: boolean; esPrincipalTemporal: boolean; clusterSize: number; activas: number };
principalName: string;
maxName?: number;
}) => {
const { info, principalName } = props;
const inactiva = info.pos == null;
const esPrin = info.esPrincipalDesignada;
const esTemp = info.esPrincipalTemporal;
// Colores: principal en verde marca, temporal en ambar, secundaria en indigo.
const tone = inactiva ? C.textMuted : esTemp ? C.warning : esPrin ? C.brandDark : C.tertiary;
const strong = esPrin
? '★ Principal'
: esTemp
? '★ Principal temporal'
: inactiva
? 'Multicuenta'
: info.pos + 'ª · ' + info.pct + '%';
// Contexto: la principal muestra cuantas cuentas cuelgan; la secundaria, de quien.
const soft = esPrin
? info.clusterSize > 1
? info.clusterSize + ' cuentas'
: 'sin secundarias'
: principalName;
const title = esPrin
? 'Cuenta principal del holding · ' + info.clusterSize + ' cuentas vinculadas (' + info.activas + ' activas)'
: (esTemp ? 'Asume el 100% mientras la principal esta en Pausa/Fuga. ' : '') +
(inactiva ? 'Fuera de la escalera (Pausa/Fuga). ' : 'Posicion ' + info.pos + 'ª → ' + info.pct + '% de la tarifa base. ') +
'Asociada a: ' + principalName;
return (
<span
title={title}
style={{
display: 'inline-flex',
alignItems: 'center',
gap: 5,
maxWidth: props.maxName || 190,
padding: '1px 7px',
marginLeft: 6,
borderRadius: 20,
background: tone + '14',
border: '1px solid ' + tone + '3D',
fontSize: 9.5,
lineHeight: 1.6,
verticalAlign: 'middle',
whiteSpace: 'nowrap',
overflow: 'hidden',
}}
>
<span style={{ fontWeight: 800, color: tone, letterSpacing: '.2px', flexShrink: 0 }}>{strong}</span>
{!!soft && (
<>
<span style={{ color: tone, opacity: 0.45, flexShrink: 0 }}>|</span>
<span style={{ color: C.textSec, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis' }}>
{esPrin ? soft : '↳ ' + soft}
</span>
</>
)}
</span>
);
};
/* Tag de membresia: el mismo Seller ID con mas de un KAM (cada membresia se
   cobra aparte y ocupa un cupo de su KAM; Finanzas la recibe en una linea). */
const MembTag = (props: { n: number; total: number }) => (
<span
title={'Membresía ' + props.n + ' de ' + props.total + ' de este Seller ID. Se cobra aparte y ocupa un cupo de su KAM; en el reporte de Cobros va sumada en una sola línea.'}
style={{
display: 'inline-flex',
alignItems: 'center',
padding: '1px 7px',
marginLeft: 6,
borderRadius: 20,
background: C.purple + '14',
border: '1px solid ' + C.purple + '3D',
color: C.purple,
fontSize: 9.5,
fontWeight: 800,
lineHeight: 1.6,
verticalAlign: 'middle',
whiteSpace: 'nowrap',
}}
>
{'Membresía ' + props.n + '/' + props.total}
</span>
);
const SortHeader = (props: { label: string; sortKey: string; current: SortConfig; onSort: (k: string) => void }) => {
const active = props.current.key === props.sortKey;
return (
<div
style={{ cursor: 'pointer', userSelect: 'none', display: 'flex', alignItems: 'center', gap: 2 }}
onClick={() => props.onSort(props.sortKey)}
>
{props.label}
<span style={{ fontSize: 8, color: active ? C.primary : C.textMuted }}>
{active ? (props.current.dir === 'asc' ? ' ▲' : ' ▼') : ''}
</span>
</div>
);
};
const CHART_MODE_OPTIONS: readonly (readonly [ChartMode, string])[] = [
['monthly', 'Mensual'],
['cumulative', 'Acumulado'],
];
// CSS_STYLES: importado desde ./theme (piel Falabella DS, misma estructura responsive).
/* ──────────────────────────────────────────────────────────────
DASHBOARD TYPES
────────────────────────────────────────────────────────────── */
type MonthlyRow = { name: string; key: string; status: MonthStatus } & Record<SellerPlan, number> & { total: number };
// downloadCSV: importado desde ./lib/csv.
function AppInner() {
const { user, signOut } = useAuth();
const isAdminUser = ADMIN_EMAILS.includes((user?.email || '').toLowerCase());
// Logo: prueba LOGO_CANDIDATES en orden; si ninguno carga, cae a la banderola.
const [logoIdx, setLogoIdx] = useState(0);
const [adminSection, setAdminSection] = useState<AdminSection>('cupos');
const [tab, setTab] = useState<Tab>('dashboard');
const [prospects, setProspects] = useState<Prospect[]>([]);
const [kamsCupos, setKamsCupos] = useState<KamCupo[]>([]);
// Categorias desde la tabla `categorias` (orden de la app). Si la tabla no
// responde, `categorias` cae a las 5 de siempre y la app sigue igual que antes.
const [categoriasRows, setCategoriasRows] = useState<CategoriaRow[]>([]);
const [categoriasError, setCategoriasError] = useState<string | null>(null);
const [catSaving, setCatSaving] = useState(false);
const categorias = useMemo(() => nombresCategorias(categoriasRows), [categoriasRows]);
const [sellers, setSellers] = useState<Seller[]>([]);
const [pricingCfg, setPricingCfg] = useState<PricingConfig>(DEFAULT_PRICING);
const [expandedGerencias, setExpandedGerencias] = useState<Record<string, boolean>>({});
const [ready, setReady] = useState(false);
const [modal, setModal] = useState<Modal>(null);
const [toast, setToast] = useState<Toast>(null);
const [selS, setSelS] = useState<Seller | null>(null);
const [form, setForm] = useState<Record<string, any>>({});
const [formErrors, setFormErrors] = useState<string[]>([]);
const [sellSort, setSellSort] = useState<SortConfig>({ key: 'seller', dir: 'asc' });
const [sCatF, setSCatF] = useState<'Todos' | Categoria>('Todos');
const [sStatusF, setSStatusF] = useState<'Todos' | SellerStatus>('Todos');
const [sPlanF, setSPlanF] = useState<'Todos' | SellerPlan>('Todos');
const [sKamF, setSKamF] = useState<string>('Todos');
const [sQ, setSQ] = useState('');
const [chartMode, setChartMode] = useState<ChartMode>('monthly');
/* Tiempo: `today` es la fecha real de negocio; `periodSelection` es lo que el
   usuario esta mirando. Nada del dashboard lee el reloj por su cuenta. */
const today = useToday();
const [periodSelection, setPeriodSelection] = useState<PeriodSelection>(() => ({ mode: 'calendar', year: today.ym.year }));
// Cierres persistidos (billing_periods + lineas), por 'YYYY-MM'.
const [closedPeriods, setClosedPeriods] = useState<ReadonlyMap<string, ClosedPeriod>>(() => new Map());
const closedCacheRef = useRef<ReadonlyMap<string, ClosedPeriod>>(new Map());
useEffect(() => {
// Auth deshabilitado - acceso abierto
}, []);
// Tablas de detalle colapsables: clave `${plan}|${grupo}` (grupo = gerencia en Full).
const [expandedDetail, setExpandedDetail] = useState<Record<string, boolean>>({});
const isDetailExpanded = useCallback((plan: SellerPlan, group: string) => !!expandedDetail[plan + '|' + group], [expandedDetail]);
const toggleDetail = useCallback((plan: SellerPlan, group: string) => {
setExpandedDetail((prev) => ({ ...prev, [plan + '|' + group]: !prev[plan + '|' + group] }));
}, []);
const setDetailGroups = useCallback((plan: SellerPlan, groups: readonly string[], open: boolean) => {
setExpandedDetail((prev) => {
const next = { ...prev };
groups.forEach((g) => (next[plan + '|' + g] = open));
return next;
});
}, []);
// FIX CRÍTICO: updateForm debe usar [key], no "value"
const updateForm = useCallback((key: string, value: any) => {
setForm((prev) => ({ ...prev, [key]: value }));
setFormErrors((prev) => prev.filter((k) => k !== key));
}, []);
// Valida los campos obligatorios para crear/editar un seller.
// Retorna la lista de keys faltantes (vacia = todo OK).
// 'tarifa' acepta 0 (cortesias). 'min' es opcional (default 6).
const validateRequiredSellerFields = useCallback((f: Record<string, any>): { keys: string[]; labels: string[] } => {
const checks: Array<{ key: string; label: string; ok: (v: any) => boolean }> = [
{ key: 'sid', label: 'Seller ID', ok: (v) => String(v ?? '').trim() !== '' },
{ key: 'seller', label: 'Seller', ok: (v) => String(v ?? '').trim() !== '' },
{ key: 'sec', label: 'Seccion', ok: (v) => String(v ?? '').trim() !== '' },
{ key: 'kam', label: 'KAM', ok: (v) => ((f.tipo ?? f.plan ?? 'Full') !== 'Full') || String(v ?? '').trim() !== '' },
{ key: 'cont', label: 'Contacto', ok: (v) => String(v ?? '').trim() !== '' },
{ key: 'mail', label: 'Email', ok: (v) => String(v ?? '').trim() !== '' },
// Para addSeller/editSeller la key es 'tipo'; para close es 'plan'. Acepta cualquiera.
{ key: f.tipo !== undefined ? 'tipo' : 'plan', label: 'Plan', ok: (v) => String(v ?? '').trim() !== '' },
// Tarifa: acepta 0 pero no '' ni null ni undefined
{ key: 'tarifa', label: 'Tarifa', ok: (v) => v !== '' && v !== null && v !== undefined && !isNaN(Number(v)) },
{ key: 'fContrato', label: 'F. Contrato', ok: (v) => String(v ?? '').trim() !== '' },
// Meses Dcto: acepta 0
{ key: 'dcto', label: 'Meses Dcto', ok: (v) => v !== '' && v !== null && v !== undefined && !isNaN(Number(v)) },
];
const missing = checks.filter((c) => !c.ok(f[c.key]));
return { keys: missing.map((m) => m.key), labels: missing.map((m) => m.label) };
}, []);
const show = useCallback((msg: string, ok: boolean = true) => {

setToast({ msg, ok });
window.setTimeout(() => setToast(null), 3000);
}, []);
const toggleSort = (setter: (v: SortConfig) => void, cur: SortConfig, key: string) =>
setter({ key, dir: cur.key === key && cur.dir === 'asc' ? 'desc' : 'asc' });
/* ──────────────────────────────────────────────────────────────
REFRESH (SUPABASE REAL via ./api)
────────────────────────────────────────────────────────────── */
/* Cierres de cobro: la lista de meses cerrados es liviana y se relee siempre;
   las lineas (inmutables) solo se piden para meses nuevos o reabiertos. Si la
   migracion aun no esta aplicada, se degrada a "ningun mes cerrado". */
const refreshClosedPeriods = useCallback(async () => {
const res = await fetchBillingPeriods();
if (res.error) {
console.warn('[cierres] billing_periods:', res.error.message);
return;
}
const infos = (res.data || []).map(closedPeriodInfoFromRow).filter((x): x is ClosedPeriodInfo => !!x);
const cache = closedCacheRef.current;
const stale = infos.filter((i) => cache.get(i.period)?.info.closedAt !== i.closedAt).map((i) => i.period);
const linesByPeriod = new Map<string, BillingLine[]>();
if (stale.length > 0) {
const lr = await fetchBillingLines(stale);
if (lr.error) {
console.warn('[cierres] billing_period_lines:', lr.error.message);
return;
}
lr.data.forEach((row) => {
const line = billingLineFromRow(row);
if (!line) return;
const arr = linesByPeriod.get(line.period) || [];
arr.push(line);
linesByPeriod.set(line.period, arr);
});
}
const next = new Map<string, ClosedPeriod>();
infos.forEach((info) => {
const cached = cache.get(info.period);
next.set(info.period, cached && cached.info.closedAt === info.closedAt ? cached : { info, lines: linesByPeriod.get(info.period) || [] });
});
closedCacheRef.current = next;
setClosedPeriods(next);
}, []);
const refreshAll = useCallback(async () => {
const [p, s, kc, pc, cat] = await Promise.all([
fetchProspects(),
fetchSellers(),
fetchKamsCupos(),
fetchPricingConfig(),
fetchCategorias(),
refreshClosedPeriods(),
]);
// Si tu ./api retorna {data, error}, esto mantiene el comportamiento anterior
if ((p as any).error) show((p as any).error.message ?? 'Error cargando prospects', false);
if ((s as any).error) show((s as any).error.message ?? 'Error cargando sellers', false);
if ((kc as any).error) show((kc as any).error.message ?? 'Error cargando kams_cupos', false);
// Multicuenta: si la migracion aun no corre, degradar sin romper la app.
if ((pc as any).error) console.warn('[multicuenta] pricing_config:', (pc as any).error.message);
// Categorias: si la migracion aun no corre, se usan las 5 de siempre.
if (cat.error) {
console.warn('[categorias]', cat.error.message);
setCategoriasError(mensajeErrorCategoria(cat.error));
} else {
setCategoriasError(null);
setCategoriasRows(filasCategorias(cat.data));
}
setProspects(((p as any).data || []).map(mapProspect));
setSellers(((s as any).data || []).map(mapSeller));
setKamsCupos(((kc as any).data || []).map(mapKamCupo));
setPricingCfg((pc as any).data ? mapPricingConfig((pc as any).data) : DEFAULT_PRICING);
}, [show, refreshClosedPeriods]);
useEffect(() => {
refreshAll().then(() => setReady(true));
// Canal propio: si billing_periods aun no existe, no afecta al canal principal.
const closuresChannel = supabase
.channel('billing-closures')
.on('postgres_changes', { event: '*', schema: 'public', table: 'billing_periods' }, () => {
refreshClosedPeriods();
})
.subscribe();
// Canal propio tambien para categorias: si la tabla aun no existe, no corta el canal principal.
const categoriasChannel = supabase
.channel('categorias-changes')
.on('postgres_changes', { event: '*', schema: 'public', table: 'categorias' }, () => {
refreshAll();
})
.subscribe();
const channel = supabase
.channel('db-changes')
.on('postgres_changes', { event: '*', schema: 'public', table: 'sellers' }, () => {
refreshAll();
})
.on('postgres_changes', { event: '*', schema: 'public', table: 'prospects' }, () => {
refreshAll();
})
.on('postgres_changes', { event: '*', schema: 'public', table: 'kams_cupos' }, () => {
refreshAll();
})
.on('postgres_changes', { event: '*', schema: 'public', table: 'pricing_config' }, () => {
refreshAll();
})
.subscribe();
return () => {
supabase.removeChannel(channel);
supabase.removeChannel(closuresChannel);
supabase.removeChannel(categoriasChannel);
};
}, [refreshAll, refreshClosedPeriods]);
// Limpiar errores de form cada vez que se abre/cierra un modal
useEffect(() => {
setFormErrors([]);
}, [modal]);
/* ──────────────────────────────────────────────────────────────
COMPUTED
────────────────────────────────────────────────────────────── */
const funnel = useMemo(
() => {
var hoy = today.date;
var base: { name: string; count: number; fill: string }[] = STAGES.filter((s) => s !== 'Cerrados').map((s) => ({
name: s as string,
count: prospects.filter((p) => p.st === s).length,
fill: SC[s],
}));
base.push({ name: 'Cerrados', count: sellers.filter((s) => s.status === 'Iniciado' && s.tipo === 'Full' && s.fContrato > hoy).length, fill: C.tertiary });
base.push({ name: 'Activos', count: sellers.filter((s) => s.status === 'Iniciado' && s.tipo === 'Full' && s.fContrato <= hoy).length, fill: C.primary });
return base;
},
[prospects, sellers, today.date]
);
/* ──────────────────────────────────────────────────────────────
MULTICUENTA — clusters derivados de la tabla sellers.
La posicion (1ª, 2ª, 3ª…) se calcula aqui en cada render: NUNCA se guarda.
────────────────────────────────────────────────────────────── */
const mc = useMemo(() => computeMulticuenta(sellers, pricingCfg), [sellers, pricingCfg]);
/* Motor de cobro unico (el mismo que usa el reporte de Cobros). Solo se usa
   para meses SIN cierre; los cerrados salen del snapshot persistido. */
const billingCtx = useMemo<BillingContext>(() => ({ positions: mc.positions }), [mc]);
const chargeFor = (s: Seller, ym: YearMonth): MonthCharge => computeMonthCharge(s, ym, billingCtx);
// Principales disponibles para asociar una secundaria en el formulario.
const principalesDisponibles = mc.principales;
// Nombre de la cuenta principal, para mostrarlo en el tag de las secundarias.
const principalNameOf = (sid: string) => {
const info = mc.bySid.get(sid);
if (!info) return '';
const p = sellers.find((x) => x.sid === info.principalSid);
return p ? p.seller : info.principalSid;
};
// Nueva logica de cupos multi-KAM:
// - kamsCuposCalc: detalle por (gerencia, kam) con usados/disponibles
// - cuposCalc: agregado por gerencia (suma de cupos de todos los KAMs)
//
// "Usados" se calculan dinamicamente desde sellers: un seller cuenta para SU kam,
// no para una cuota global de la gerencia.
const kamsCuposCalc = useMemo(() => {
return kamsCupos.map((kc) => {
// Sellers individuales: 1 cuenta = 1 cupo, criterio original.
const individuales = sellers.filter(
(s) => s.sec === kc.gerencia && s.kam === kc.kam && s.tipo === 'Full' && s.status !== 'Fuga' && !mc.mcSids.has(s.sid)
).length;
// Cuentas multicuenta: pareo ceil(activas del KAM / divisor) POR cluster.
// Pausa/Fuga liberan cupo automaticamente (solo cuentan las activas).
const deMulticuenta = mc.cuposKamGer.get(kc.kam + '|' + kc.gerencia) || 0;
const u = individuales + deMulticuenta;
return {
id: kc.id,
gerencia: kc.gerencia,
kam: kc.kam,
total: kc.cupoTotal,
usados: u,
disp: Math.max(0, kc.cupoTotal - u),
};
});
}, [kamsCupos, sellers, mc]);
/* Metricas de cupos para las calugas de Cobros:
   - total/ocupados oficiales (criterio !Fuga, igual que la barra y el panel)
   - cupos de Full ACTIVOS (solo Iniciado): individuales + pareo multicuenta
   - cupos retenidos por sellers en Pausa (individuales Full; las multicuenta
     en pausa liberan cupo por diseño) */
const cupoStats = useMemo(() => {
let total = 0, ocupados = 0, activos = 0, pausaRet = 0;
kamsCupos.forEach((kc) => {
total += kc.cupoTotal;
const indAct = sellers.filter(
(s) => s.sec === kc.gerencia && s.kam === kc.kam && s.tipo === 'Full' && s.status === 'Iniciado' && !mc.mcSids.has(s.sid)
).length;
const indPausa = sellers.filter(
(s) => s.sec === kc.gerencia && s.kam === kc.kam && s.tipo === 'Full' && s.status === 'Pausa' && !mc.mcSids.has(s.sid)
).length;
const deMC = mc.cuposKamGer.get(kc.kam + '|' + kc.gerencia) || 0;
activos += indAct + deMC;
pausaRet += indPausa;
ocupados += indAct + indPausa + deMC;
});
/* Criterio unico en toda la app:
     ACTIVO  = status 'Iniciado' (Pausa NO es activo)
     OCUPADO = activos + los cupos que retienen los que estan en Pausa
   Las calugas hablan de activos; la columna Cupos del panel muestra ocupados
   (por eso puede ser mayor) y lo retenido se informa aparte. */
const esActivo = (s: Seller) => s.status === 'Iniciado';
const fullSellers = sellers.filter((s) => s.tipo === 'Full' && esActivo(s)).length;
const mcFullActivos = sellers.filter((s) => s.tipo === 'Full' && esActivo(s) && mc.mcSids.has(s.sid)).length;
const premSellers = sellers.filter((s) => s.tipo === 'Premium' && esActivo(s)).length;
const basSellers = sellers.filter((s) => s.tipo === 'Basico' && esActivo(s)).length;
return { total, ocupados, activos, pausaRet, mcFullActivos, fullSellers, premSellers, basSellers };
}, [kamsCupos, sellers, mc]);
// Agregado por gerencia (compatibilidad + visualizacion colapsada)
const cuposCalc = useMemo(() => {
return categorias.map((cat) => {

const rowsCat = kamsCuposCalc.filter((r) => r.gerencia === cat);
const total = rowsCat.reduce((a, r) => a + r.total, 0);
const usados = rowsCat.reduce((a, r) => a + r.usados, 0);
const disp = Math.max(0, total - usados);
// "e" mantiene retrocompatibilidad: nombres de KAMs concatenados (display only).
const kamsLabel = rowsCat.length > 0 ? rowsCat.map((r) => r.kam).join(', ') : (KAM_POR_CATEGORIA[cat] || '-');
return { g: cat, e: kamsLabel, u: usados, d: disp, total, kams: rowsCat };
});
}, [kamsCuposCalc, categorias]);
const kamFilterOptions = useMemo(
() =>
Array.from(new Set(kamsCupos.map((k) => k.kam).concat(sellers.map((s) => s.kam))))
.filter((k) => k && k !== '-')
.sort((a, b) => a.localeCompare(b)),
[kamsCupos, sellers]
);
const filteredSellers = useMemo(
() =>
sortData(
sellers.filter((s) => {
if (sCatF !== 'Todos' && s.sec !== sCatF) return false;
if (sStatusF !== 'Todos' && s.status !== sStatusF) return false;
if (sPlanF !== 'Todos' && s.tipo !== sPlanF) return false;
if (sKamF !== 'Todos' && s.kam !== sKamF) return false;
if (
sQ &&
!s.seller.toLowerCase().includes(sQ.toLowerCase()) &&
!s.sid.toLowerCase().includes(sQ.toLowerCase())
)
return false;
return true;
}),
sellSort
),
[sellers, sCatF, sStatusF, sPlanF, sKamF, sQ, sellSort]
);
const activeSellers = useMemo(() => sellers.filter((s) => s.status === 'Iniciado'), [sellers]);
const byPlan = (arr: Seller[], plan: SellerPlan) => arr.filter((s) => s.tipo === plan);
/* Membresias: posicion de cada fila entre las del mismo Seller ID (solo si tiene mas de una). */
const membresias = useMemo(() => {
const bySeller = new Map<string, Seller[]>();
sellers.forEach((s) => bySeller.set(s.sellerId, [...(bySeller.get(s.sellerId) || []), s]));
const pos = new Map<string, { n: number; total: number }>();
bySeller.forEach((rows) => {
if (rows.length < 2) return;
rows
.slice()
.sort((a, b) => membershipNumber(a) - membershipNumber(b))
.forEach((r, i) => pos.set(r.sid, { n: i + 1, total: rows.length }));
});
return pos;
}, [sellers]);
const membTagOf = (sid: string) => {
const p = membresias.get(sid);
return p ? <MembTag n={p.n} total={p.total} /> : null;
};
const membLabelOf = (s: Seller) => {
const p = membresias.get(s.sid);
return p ? ' · membresía ' + p.n + ' de ' + p.total + ' (KAM ' + s.kam + ')' : '';
};
/* ──────────────────────────────────────────────────────────────
PERIODO Y LEDGER — la ventana que mira el usuario es independiente de hoy.
Cada mes sale del snapshot si esta cerrado, o del motor si no; KPIs,
graficos, tablas y CSV leen todos del mismo ledger.
────────────────────────────────────────────────────────────── */
const availableYears = useMemo(() => {
const closedMonths = Array.from(closedPeriods.keys())
.map(parseYearMonth)
.filter((m): m is YearMonth => !!m);
return getAvailableYears([...collectSellerDataMonths(sellers), ...closedMonths], today.ym);
}, [sellers, closedPeriods, today.ym]);
const selection = useMemo(() => clampSelection(periodSelection, availableYears), [periodSelection, availableYears]);
const viewWindow = useMemo(() => buildViewWindow(selection, today.ym), [selection, today.ym]);
const monthLabels = useMemo(() => windowMonthLabels(viewWindow), [viewWindow]);
const dashLedger = useMemo(
() => buildLedger({ months: viewWindow.months, today: today.ym, sellers, ctx: billingCtx, closed: closedPeriods }),
[viewWindow, today.ym, sellers, billingCtx, closedPeriods]
);
const dashSummary = useMemo(() => summarizeLedger(dashLedger, viewWindow.ytdMonths), [dashLedger, viewWindow]);
const monthStatusCounts = useMemo(() => countMonthsByStatus(dashLedger.months), [dashLedger]);
// Cobros es operativo: siempre el año en curso, con el año explicito en la etiqueta.
const cobrosSummary = useMemo(() => {
const w = buildViewWindow({ mode: 'calendar', year: today.ym.year }, today.ym);
return summarizeLedger(buildLedger({ months: w.months, today: today.ym, sellers, ctx: billingCtx, closed: closedPeriods }), w.ytdMonths);
}, [today.ym, sellers, billingCtx, closedPeriods]);
const todayKey = serializeYearMonth(today.ym);
const monthColumns = useMemo<MonthColumn[]>(
() =>
dashLedger.months.map((m, i) => ({
key: m.key,
label: monthLabels[i],
status: m.status,
isCurrent: m.key === todayKey,
title: monthStatusTitle(m.status, m.closed),
})),
[dashLedger, monthLabels, todayKey]
);
const monthlyBreakdown = useMemo<MonthlyRow[]>(
() =>
monthlyTotalsBy(dashLedger, 'tipo', PLAN_TYPES).map((m, i) => ({
name: monthLabels[i],
key: m.key,
status: m.status,
Full: m.values.Full || 0,
Premium: m.values.Premium || 0,
Basico: m.values.Basico || 0,
total: m.total,
})),
[dashLedger, monthLabels]
);
const windowRev = useMemo(() => monthlyBreakdown.reduce((s, m) => s + m.total, 0), [monthlyBreakdown]);
const kpi = useMemo(() => {
// Conteos de SELLERS (un seller con dos membresias cuenta una vez); los de cupos y revenue van por membresia.
const porEstado = sellersByAggregateStatus(sellers);
const pausa = porEstado.Pausa;
const fug = porEstado.Fuga;
const pipe = prospects.filter((p) => ACTIVE_STAGES.includes(p.st)).length;
var hoy = today.date;
const cerr = sellers.filter((s) => s.status === 'Iniciado' && s.tipo === 'Full' && s.fContrato > hoy).length;
const actReal = sellers.filter((s) => s.status === 'Iniciado' && s.tipo === 'Full' && s.fContrato <= hoy).length;
const noInt = prospects.filter((p) => p.st === 'No Interesado').length;
const cupD = cuposCalc.reduce((a, c) => a + c.d, 0);
const totalTarifa = activeSellers.reduce((s, sl) => s + sl.tarifa, 0);
const planCounts: Record<SellerPlan, number> = { Full: 0, Premium: 0, Basico: 0 };
const planRevs: Record<SellerPlan, number> = { Full: 0, Premium: 0, Basico: 0 };
PLAN_TYPES.forEach((p) => {
planCounts[p] = uniqueSellerCount(byPlan(activeSellers, p));
planRevs[p] = byPlan(activeSellers, p).reduce((s, sl) => s + sl.tarifa, 0);
});
return {
tot: porEstado.Iniciado + porEstado.Pausa,
act: uniqueSellerCount(activeSellers),
actFull: actReal,
planCounts,
planRevs,
pausa,
fug,
pipe,
cerr,
noInt,
cupD,
totalTarifa,
avgTicket: activeSellers.length > 0 ? totalTarifa / activeSellers.length : 0,
enDcto: activeSellers.filter((s) => s.dcto > 0).length,
};
}, [sellers, prospects, cuposCalc, activeSellers, today.date]);
// Vistas de un solo mes (categoria / plan): mes de hoy si esta en la ventana; si no, el ultimo.
const focusMonth = useMemo(() => getFocusMonth(dashLedger, today.ym), [dashLedger, today.ym]);
const revByCategory = useMemo(
() => revenueBy(focusMonth, 'seccion', categorias).map((x) => ({ name: x.name, revenue: x.value })),
[focusMonth, categorias]
);
const planRevDist = useMemo(
() => revenueBy(focusMonth, 'tipo', PLAN_TYPES).map((x) => ({ name: x.name, value: x.value, fill: PLAN_COLORS[x.name as SellerPlan] })),
[focusMonth]
);
const statusDist = useMemo(
() =>
[
{ name: 'Activo', value: kpi.act, fill: C.primary },
{ name: 'Pausa', value: kpi.pausa, fill: C.warning },
{ name: 'Fuga', value: kpi.fug, fill: C.danger },
].filter((d) => d.value > 0),
[kpi]
);
const histogramData = useMemo(() => {
if (chartMode === 'monthly') return monthlyBreakdown;
let cumFull = 0,
cumPrem = 0,
cumBasico = 0;
return monthlyBreakdown.map((m) => {
cumFull += m.Full || 0;
cumPrem += m.Premium || 0;
cumBasico += m.Basico || 0;
return { ...m, Full: cumFull, Premium: cumPrem, Basico: cumBasico, total: cumFull + cumPrem + cumBasico };
});
}, [monthlyBreakdown, chartMode]);
/* ── Detalle por plan. Los sellers vigentes sin cobro en la ventana solo se
   listan si la ventana llega a hoy o al futuro (en un año pasado serian ruido). */
const includeCurrentSellers = viewWindow.months.some((m) => compareYearMonth(m, today.ym) >= 0);
// Metricas de estado (activos, pipeline, status) no tienen historia: siempre son de hoy.
const nowSuffix = viewWindow.containsToday ? '' : ' · hoy';
const detailFull = useMemo(
() => buildDetailGroups({ ledger: dashLedger, sellers, plan: 'Full', groupBySeccion: true, groupOrder: categorias, includeCurrentSellers }),
[dashLedger, sellers, includeCurrentSellers, categorias]
);
const detailPremium = useMemo(
() => buildDetailGroups({ ledger: dashLedger, sellers, plan: 'Premium', groupBySeccion: false, groupOrder: [], includeCurrentSellers }),
[dashLedger, sellers, includeCurrentSellers]
);
const detailBasico = useMemo(
() => buildDetailGroups({ ledger: dashLedger, sellers, plan: 'Basico', groupBySeccion: false, groupOrder: [], includeCurrentSellers }),
[dashLedger, sellers, includeCurrentSellers]
);
const downloadDetailCsv = (plan: SellerPlan, groups: readonly DetailGroup<Seller>[]) => {
const t = detailCsvTable(groups, monthLabels, monthColumns.map((m) => m.status));
downloadCSV(periodFileName('detalle_cobros_' + plan.toLowerCase(), viewWindow), t.headers, t.rows);
};
const openMonthCharge = (row: DetailRow<Seller>, monthIdx: number) => {
const s = row.seller;
const m = dashLedger.months[monthIdx];
if (!s || !m || m.status === 'closed') return;
const ch = chargeFor(s, m.ym);
setForm({ customAmount: ch.amount > 0 ? String(ch.amount) : '', removeCustom: false });
setModal({ type: 'editMonthCharge', data: { seller: s, ym: m.ym } });
};
/* ──────────────────────────────────────────────────────────────
ACTIONS (SUPABASE via ./api + refreshAll)
────────────────────────────────────────────────────────────── */
const saveProspect = (isNew: boolean) => {
if (!form.id || !form.s || !form.c) {
show('Completa ID, Seller y Categoria', false);
return;
}
upsertProspect({
id: form.id,
seller: form.s,
status: isNew ? 'Prospectos' : (form.st || 'Prospectos'),
tipo: form.t || 'Cartera',
categoria: form.c,
nombre: form.n || '',
mail: form.m || '',
tel: form.tel || '',
note: form.note || '',
}).then((res: any) => {
if (res.error) {

show(res.error.message, false);
return;
}
refreshAll().then(() => {
show(isNew ? 'Prospecto agregado' : 'Prospecto actualizado');
setModal(null);
});
});
};
(p: Prospect, ns: ProspectStage) => {
if (ns === 'Cerrados') {
// Verificar que al menos UN KAM de esa gerencia tenga cupo disponible.
const algunKamConCupo = kamsCuposCalc.some((r) => r.gerencia === p.c && r.disp > 0);
if (!algunKamConCupo) {
show('Sin cupos en ' + p.c + ' (ningun KAM disponible)', false);
return;
}
setForm({ plan: 'Full', tarifa: 990000, dcto: 2, min: 6, sec: p.c, kam: '' });
setModal({ type: 'close', data: p });
return;
}
updateProspectStatus(p.id, ns).then((res: any) => {
if (res.error) {
show(res.error.message, false);
return;
}
refreshAll().then(() => show(p.s + ' -> ' + ns));
});
};
const confirmClose = () => {
if (!modal || modal.type !== 'close') {
show('Error', false);
return;
}
// Validar campos obligatorios
const validation = validateRequiredSellerFields(form);
if (validation.keys.length > 0) {
setFormErrors(validation.keys);
show('Faltan campos obligatorios: ' + validation.labels.join(', '), false);
return;

}
const p = modal.data;
// Seller ID sin espacios y en mayuscula (el 26-oct entro " SCF737B" con un espacio).
const sidIn = normalizeSellerId(form.sid || p.id);
if (!isValidSellerId(sidIn)) {
setFormErrors(['sid']);
show('El Seller ID solo puede tener letras y números (ej. SC1A2B3)', false);
return;
}
// Antes se pisaba la fila existente sin avisar. Un mismo seller con otro KAM se agrega desde Cobros.
const yaEnCobros = membershipsOf(sellers, sidIn);
if (yaEnCobros.length > 0) {
setFormErrors(['sid']);
show(
'El Seller ID ' + sidIn + ' ya está en Cobros (' + yaEnCobros[0].seller + ', KAM ' + yaEnCobros.map((m) => m.kam).join(' y ') + '). ' +
'Si suma otro KAM, agrégalo desde Cobros › + Agregar: queda como segunda membresía.',
false
);
return;
}
const doSeller = () => {
// Validar cupo del KAM elegido (no de la gerencia agregada).
const seccion = (form.sec || p.c) as Categoria;
const esFull = (form.plan || 'Full') === 'Full';
// Premium/Basico: sin KAM y sin consumo de cupo (se guardan con '-').
const kamElegido = esFull ? String(form.kam || '').trim() : '-';
if (esFull) {
if (!kamElegido) {
show('Debes seleccionar un KAM', false);
return;
}
const kamRow = kamsCuposCalc.find((r) => r.gerencia === seccion && r.kam === kamElegido);
if (!kamRow) {
show('El KAM "' + kamElegido + '" no esta asignado a ' + seccion, false);
return;
}
if (kamRow.disp <= 0 && p.st !== 'Cerrados') {
show('Sin cupos para ' + kamElegido + ' en ' + seccion, false);
return;
}
}
// Ya no usamos upsertCupo: los usados son derivados de la tabla sellers.
upsertSeller({
sid: sidIn,
seller_id: sidIn,
seller: form.seller || p.s,
seccion: seccion,
kam: kamElegido,
contacto: form.cont || p.n || '',
mail: form.mail || p.m || '',
status: 'Iniciado',
tipo: form.plan || 'Full',
tarifa: Number(form.tarifa) || 0,
f_contrato: form.fContrato,
f_termino: null,
dcto: Number(form.dcto) || 2,
min_meses: Number(form.min) || 6,
custom_dctos: {},
})
.then((res: any) => {
if (res.error) {
show(res.error.message, false);
return;
}
// === NOTIFICACION TEAMS: nuevo seller en Cobros ===
notifySellerEvent({
event: 'created',
seller: {
sid: sidIn,
seller: form.seller || p.s,

mail: form.mail || p.m || '',
contacto: form.cont || p.n || '',
seccion: form.sec || p.c,
tipo: form.plan || 'Full',
kam: kamElegido,
},
eventDate: form.fContrato,
kamEmail: user?.email || '',
});
// ============================================
refreshAll().then(() => {
show(p.s + ' cerrado y en Cobros');
setModal(null);
});
});
};
if (p.st !== 'Cerrados') {
updateProspectStatus(p.id, 'Cerrados').then((res: any) => {
if (res.error) {
show(res.error.message, false);
return;
}
doSeller();
});
} else {
doSeller();
}
};
const saveSeller = () => {
// Validar campos obligatorios
const validation = validateRequiredSellerFields(form);
if (validation.keys.length > 0) {
setFormErrors(validation.keys);
show('Faltan campos obligatorios: ' + validation.labels.join(', '), false);
return;
}
const newStatus = form.status || 'Iniciado';
// Sin F.Termino una Fuga no tiene fin de facturacion: el motor no la cobraria.
if (newStatus === 'Fuga' && !String(form.fTermino ?? '').trim()) {
setFormErrors(['fTermino']);
show('Una Fuga requiere F.Termino (ultimo mes facturado segun el corte del dia 25)', false);
return;
}
// ─ Seller ID: llave de la fila (rowSid) y Seller ID real (sellerId) ─
// Al editar la llave no cambia: cambiarla creaba una fila nueva y la vieja seguia cobrando.
const tipoNuevo = (form.tipo || 'Full') as SellerPlan;
const kamNuevo = tipoNuevo === 'Full' ? String(form.kam || '-') : '-';
let rowSid: string;
let sellerId: string;
let membresiaNueva: { n: number } | null = null;
if (form._isNew) {
sellerId = normalizeSellerId(form.sid);
if (!isValidSellerId(sellerId)) {
setFormErrors(['sid']);
show('El Seller ID solo puede tener letras y números (ej. SC1A2B3)', false);
return;
}
rowSid = sellerId;
const existentes = membershipsOf(sellers, sellerId);
if (existentes.length > 0) {
// Antes esto pisaba la fila existente sin avisar. Ahora es otra membresia, con otro KAM.
const problema = newMembershipProblem(existentes, { tipo: tipoNuevo, kam: kamNuevo, esMulticuenta: !!form.esMulticuenta });
if (problema) {
setFormErrors(['kam']);
show(problema, false);
return;
}
const n = existentes.length + 1;
const kamRow = kamsCuposCalc.find((r) => r.gerencia === form.sec && r.kam === kamNuevo);
const ok = window.confirm(
'El Seller ID ' + sellerId + ' ya existe: ' +
existentes.map((m) => m.seller + ' · KAM ' + m.kam + ' · ' + m.status).join('; ') + '.\n\n' +
'¿Agregar una ' + n + 'ª membresía con KAM ' + kamNuevo + '?\n' +
'· Se cobra aparte: ' + fmtFull(Number(form.tarifa) || 0) + ' + IVA al mes, con su propia promo.\n' +
'· Ocupa 1 cupo de ' + kamNuevo + (kamRow ? ' (hoy le quedan ' + kamRow.disp + ')' : '') + '.\n' +
'· En el reporte de Cobros va en la misma línea del Seller ID, con el total.'
);
if (!ok) return;
rowSid = nextMembershipSid(sellerId, sellers.map((s) => s.sid));
membresiaNueva = { n };
}
} else {
rowSid = String(form._origSid || form.sid);
const actual = sellers.find((s) => s.sid === rowSid);
sellerId = actual?.sellerId || normalizeSellerId(rowSid);
const otras = membershipsOf(sellers, sellerId).filter((m) => m.sid !== rowSid);
if (otras.length > 0) {
if (form.esMulticuenta && actual && membershipNumber(actual) > 1) {
show('Una segunda membresía no puede ser multicuenta: se cobra completa.', false);
return;
}
if (kamCollision(otras, { kam: kamNuevo, status: newStatus, tipo: tipoNuevo })) {
setFormErrors(['kam']);
show('Este seller ya tiene otra membresía vigente con ' + kamNuevo + '. Elige otro KAM.', false);
return;
}
}
}
// === Aviso a Teams: segun el estado del SELLER (todas sus membresias), no de la fila ===
// Looker y Salesforce tienen una cuenta por Seller ID: una membresia extra no crea cuenta
// y pausar una membresia no corta el acceso si otra sigue activa.
const prevSeller = sellers.find((s) => s.sid === rowSid);
const delSeller = membershipsOf(sellers, sellerId);
const event = sellerAccessEvent(
delSeller.map((s) => s.status),
[...delSeller.filter((s) => s.sid !== rowSid).map((s) => s.status), newStatus],
!!form._isNew
);
// ===================================================
// ─ Multicuenta: coherencia del vinculo antes de guardar ─
const seraPrincipal = !!form.esMulticuenta && !form.principalSid;
const eraPrincipal = !!prevSeller && prevSeller.esMulticuenta && !prevSeller.principalSid;
const dependientes = sellers.filter((x) => x.principalSid && x.principalSid === rowSid);
if (dependientes.length > 0 && !seraPrincipal) {
show('Esta cuenta es principal de ' + dependientes.length + ' secundaria(s). Reasignalas antes de cambiarla.', false);
return;
}
if (form.esMulticuenta && form.principalSid) {
if (form.principalSid === rowSid) {
show('Una cuenta no puede asociarse a si misma', false);
return;
}
const pr = sellers.find((x) => x.sid === form.principalSid);
if (!pr || !pr.esMulticuenta || pr.principalSid) {
show('La cuenta principal seleccionada no es valida (debe ser una principal multicuenta)', false);
return;
}
}
upsertSeller({
sid: rowSid,
seller_id: sellerId,
seller: form.seller,
seccion: form.sec,
kam: kamNuevo,
contacto: form.cont || '',
mail: form.mail || '',
status: newStatus,
tipo: form.tipo || 'Full',
tarifa: Number(form.tarifa) || 0,
f_contrato: form.fContrato || null,
f_termino: form.fTermino || null,
dcto: Number(form.dcto) || 0,
min_meses: Number(form.min) || 6,
custom_dctos: form.customDctos || {},
es_multicuenta: !!form.esMulticuenta,
principal_sid: form.esMulticuenta && form.principalSid ? form.principalSid : null,
/* Al nacer un holding se CONGELAN las condiciones vigentes: lo que se
   acuerda hoy con el seller queda pactado y no cambia si despues se
   editan las reglas generales. Si ya era principal, se respeta lo suyo. */
pricing_override: seraPrincipal
? (eraPrincipal
? (prevSeller?.pricingOverride
// Se preserva la fecha original del pacto: guardar la principal no lo re-pacta.
? toPricingOverride(prevSeller.pricingOverride, prevSeller.pricingOverride.updatedBy, prevSeller.pricingOverride.updatedAt || today.date)
: null)
: toPricingOverride(pricingCfg, user?.email || '', today.date))
: null,
}).then((res: any) => {
if (res.error) {
show(res.error.message, false);
return;
}
// === NOTIFICACION TEAMS: disparar mensaje segun el evento detectado ===
if (event) {
// Determinar fecha del evento segun el tipo:
// - created: f_contrato (fecha de inicio del servicio)
// - fuga: f_termino del seller
// - pausa/reactivacion: hoy (es la fecha en que se hace el cambio)
let eventDate: string;
if (event === 'created') {
eventDate = form.fContrato || today.date;
} else if (event === 'fuga') {
eventDate = form.fTermino || today.date;
} else {
eventDate = today.date;
}
notifySellerEvent({
event,
seller: {
sid: sellerId,
seller: form.seller,
mail: form.mail || '',
contacto: form.cont || '',
seccion: form.sec,

tipo: form.tipo || 'Full',
kam: form.kam || '-',
},
eventDate,
kamEmail: user?.email || '',
});
}
// ================================================================
refreshAll().then(() => {
show(membresiaNueva ? 'Membresía ' + membresiaNueva.n + ' agregada' : form._isNew ? 'Seller agregado' : 'Seller actualizado');
setModal(null);
});
});
};
const deleteSeller = (s: Seller) => {
if (!window.confirm('Eliminar ' + s.seller + membLabelOf(s) + '?')) return;
deleteSellerDB(s.sid).then((res: any) => {
if (res.error) {
show(res.error.message, false);
return;
}
refreshAll().then(() => show(s.seller + ' eliminado'));
});
};
const saveCupos = () => {
// Cada fila de kamsCuposCalc se actualiza con el nuevo cupo_total ingresado.
Promise.all(
kamsCuposCalc.map((k) =>
upsertKamCupo({
id: k.id,
gerencia: k.gerencia,
kam_nombre: k.kam,
cupo_total: Number(form['t_' + k.id] ?? k.total),
})
)
).then(() =>
refreshAll().then(() => {
show('Cupos actualizados');
setModal(null);
})
);
};
const addKam = (gerencia: Categoria, kamNombre: string) => {
const nombre = kamNombre.trim();
if (!nombre) {

show('Ingresa el nombre del KAM', false);
return;
}
// Check duplicado
const yaExiste = kamsCupos.some((k) => k.gerencia === gerencia && k.kam.toLowerCase() === nombre.toLowerCase());
if (yaExiste) {
show('Ese KAM ya esta en ' + gerencia, false);
return;
}
upsertKamCupo({ gerencia, kam_nombre: nombre, cupo_total: 12 }).then((res: any) => {
if (res.error) {
show(res.error.message, false);
return;
}
refreshAll().then(() => show('KAM ' + nombre + ' agregado a ' + gerencia));
});
};
const removeKam = (kc: { id: string; gerencia: string; kam: string }) => {
// Validar que no tenga sellers activos
const sellersDelKam = sellers.filter(
(s) => s.sec === kc.gerencia && s.kam === kc.kam && s.status !== 'Fuga' && s.tipo === 'Full'
).length;
if (sellersDelKam > 0) {
show(
'No se puede quitar a ' + kc.kam + ': tiene ' + sellersDelKam + ' seller(s) Full activo(s). Reasignalos primero.',
false
);
return;
}
if (!window.confirm('Quitar a ' + kc.kam + ' de ' + kc.gerencia + '?')) return;
deleteKamCupo(kc.id).then((res: any) => {
if (res.error) {
show(res.error.message, false);
return;
}
refreshAll().then(() => show(kc.kam + ' removido de ' + kc.gerencia));
});
};
/* Categorias: se agregan al final y quedan sin KAMs (se asignan en "gestionar
   KAMs"). Solo se quita una categoria sin KAMs, sellers ni prospectos; la base
   tambien lo impide. Resuelve true si quedo creada. */
const addCategoria = async (nombreIn: string): Promise<boolean> => {
const nombre = normalizarNombreCategoria(nombreIn);
const problema = problemaNuevaCategoria(nombre, categorias);
if (problema) {
show(problema, false);
return false;
}
setCatSaving(true);
const res = await Promise.resolve(insertCategoria({ nombre, orden: siguienteOrden(categoriasRows) })).finally(() => setCatSaving(false));
if (res.error) {
show(mensajeErrorCategoria(res.error), false);
return false;
}
await refreshAll();
show('Categoría ' + nombre + ' agregada. Asígnale KAMs en "gestionar KAMs".');
return true;
};
const removeCategoria = (nombre: string) => {
const uso = usoDeCategoria(nombre, { kams: kamsCupos, sellers, prospectos: prospects });
if (categoriaEnUso(uso)) {
show('No se puede quitar ' + nombre + ': tiene ' + describirUsoCategoria(uso) + '. Reasigna o quita eso primero.', false);
return;
}
if (!window.confirm('Quitar la categoría ' + nombre + '?')) return;
deleteCategoria(nombre).then((res) => {
if (res.error) {
show(mensajeErrorCategoria(res.error), false);
return;
}
if (!res.data || res.data.length === 0) {
show('No se pudo quitar ' + nombre + ': solo un administrador puede quitar categorías', false);
return;
}
refreshAll().then(() => show('Categoría ' + nombre + ' quitada'));
});
};
const saveMonthCharge = () => {
if (!modal || modal.type !== 'editMonthCharge') return;
const s = modal.data.seller;
const mk = serializeYearMonth(modal.data.ym);
if (closedPeriods.has(mk)) {
show('El mes ' + formatMonthTitle(modal.data.ym) + ' esta cerrado: no se puede editar', false);
return;
}
const newD = { ...(s.customDctos || {}) };
if (form.removeCustom) {
delete newD[mk];
} else {

const amt = Number(form.customAmount);
if (Number.isNaN(amt) || amt < 0) {
show('Monto invalido', false);
return;
}
newD[mk] = amt;
}
upsertSeller({
sid: s.sid,
seller_id: s.sellerId,
seller: s.seller,
seccion: s.sec,
kam: s.kam,
contacto: s.cont,
mail: s.mail,
status: s.status,
tipo: s.tipo,
tarifa: s.tarifa,
f_contrato: s.fContrato || null,
f_termino: s.fTermino || null,
dcto: s.dcto,
min_meses: s.min,
custom_dctos: newD,
}).then((res: any) => {
if (res.error) {
show(res.error.message, false);
return;
}
refreshAll().then(() => {
show('Cobro actualizado');
setModal(null);
});
});
};
/* Reporte de cobros: siempre con periodo explicito. close = congelar el mes
   (snapshot inmutable); un mes ya cerrado se reenvia desde su snapshot. */
const sendBillingReport = async () => {
const period = parseYearMonth(form.billingPeriod);
if (!period) {
show('Selecciona un mes valido', false);
return;
}
const close = !!form.billingClose && !closedPeriods.has(serializeYearMonth(period)) && canClosePeriod(period, today.ym);
const label = formatMonthTitle(period);
const question = close
? 'Enviar el reporte de ' + label + ' y CERRAR el mes? Sus cobros quedan congelados y no se pueden editar desde la app.'
: 'Enviar el reporte de cobros de ' + label + '?';
if (!window.confirm(question)) return;
show('Generando reporte...');
const res = await triggerMonthlyBillingReport({ period, close });
if (res.ok) {
const d = res.details as { sellersFacturados?: number; closed?: boolean } | undefined;
show('Reporte enviado: ' + (d?.sellersFacturados || 0) + ' sellers facturados' + (d?.closed ? ' · ' + label + ' cerrado' : ''));
setModal(null);
} else if (res.staleServer) {
// Motor distinto entre app y Edge Function: no puede quedar en un toast de 3 s.
window.alert(res.error);
} else {
show('Error: ' + (res.error || 'desconocido'), false);
}
// El cierre pudo persistirse aunque Teams o Storage fallaran.
refreshClosedPeriods();
};
const rf = (label: string, k: string, opts?: { type?: string; options?: readonly string[] | string[]; w?: string }) => (
<FormField
label={label}
value={String(form[k] ?? '')}
onChange={(v) => updateForm(k, v)}
type={opts?.type}
opts={opts?.options}
w={opts?.w}
hasError={formErrors.includes(k)}
/>
);
if (!ready) {
return (
<div
style={{
background: C.bg,
minHeight: '100vh',
display: 'flex',
alignItems: 'center',
justifyContent: 'center',
fontFamily: "'DM Sans', system-ui, sans-serif",
}}
>
<div style={{ textAlign: 'center', color: C.primary }}>
<div
style={{
width: 40,
height: 40,
border: '3px solid ' + C.primaryLight,
borderTop: '3px solid ' + C.primary,
borderRadius: '50%',
animation: 'spin 1s linear infinite',
margin: '0 auto 12px',
}}
/>
<span style={{ fontSize: 14, fontWeight: 600 }}>Cargando...</span>
</div>
</div>
);
}
return (
<div style={{ background: C.bg, minHeight: '100vh', color: C.text, fontFamily: FONT_FAMILY }}>
<style>{CSS_STYLES}</style>
{toast && (
<div
style={{
position: 'fixed',
top: 20,
right: 20,
padding: '12px 22px',

borderRadius: 12,
fontSize: 13,
fontWeight: 600,
zIndex: 200,
animation: 'si .2s ease-out',
boxShadow: '0 4px 16px rgba(0,0,0,.1)',
background: toast.ok ? C.primaryLight : C.dangerLight,
color: toast.ok ? C.primaryDark : C.danger,
border: '1px solid ' + (toast.ok ? C.primary : C.danger),
}}
>
{toast.msg}
</div>
)}
{/* MODALS */}
{modal && (
<div
style={{
position: 'fixed',
inset: 0,
background: 'rgba(0,0,0,.4)',
backdropFilter: 'blur(4px)',
display: 'flex',
alignItems: 'center',
justifyContent: 'center',
zIndex: 100,
padding: 20,
}}
onClick={() => setModal(null)}
>
<div
className="si"
style={{
background: C.bgCard,
border: '1px solid ' + C.border,
borderRadius: 18,
padding: 28,
maxWidth: 580,
width: '100%',
maxHeight: '90vh',
overflowY: 'auto',
boxShadow: '0 20px 60px rgba(0,0,0,.12)',
}}
onClick={(e) => e.stopPropagation()}
>
{(modal.type === 'addProspect' || modal.type === 'editProspect') && (

<>
<h3 style={{ margin: '0 0 18px', color: C.primary, fontSize: 17, fontWeight: 700 }}>
{modal.type === 'addProspect' ? 'Agregar Prospecto' : 'Editar Prospecto'}
</h3>
<div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
{rf('Seller ID', 'id', { w: '1 1 140px' })}
{rf('Nombre Seller', 's')}
{rf('Categoria', 'c', { options: categorias })}
{rf('Tipo', 't', { options: ['Cartera', 'Autogestionado'] })}
{rf('Contacto', 'n')}
{rf('Email', 'm')}
{rf('Telefono', 'tel', { w: '1 1 140px' })}
{rf('Nota', 'note')}
</div>
<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
<button className="btn btn-ghost" onClick={() => setModal(null)}>
Cancelar
</button>
<button className="btn btn-primary" onClick={() => saveProspect(modal.type === 'addProspect')}>
{modal.type === 'addProspect' ? 'Agregar' : 'Guardar'}
</button>
</div>
</>
)}
{modal.type === 'close' && (
<>
<h3 style={{ margin: '0 0 10px', color: C.primary, fontSize: 17, fontWeight: 700 }}>
Cerrar y Mover a Cobros
</h3>
<p style={{ color: C.textSec, fontSize: 13, margin: '0 0 16px' }}>
<strong style={{ color: C.text }}>{modal.data.s}</strong> pasa a Cobros SE.
</p>
<div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
{rf('Seller ID', 'sid', { w: '1 1 120px' })}
{rf('Seller', 'seller')}
{rf('Seccion', 'sec', { options: categorias })}
{(form.plan || 'Full') === 'Full' ? (
rf('KAM', 'kam', { options: kamsCuposCalc.filter((r) => r.gerencia === (form.sec || modal.data.c)).map((r) => r.kam) })
) : (
<div style={{ flex: '1 1 160px', display: 'flex', alignItems: 'flex-end', paddingBottom: 6 }}>
<span style={{ fontSize: 11, color: C.textMuted }}>Sin KAM — Premium/Básico no ocupan cupos</span>
</div>
)}
{rf('Contacto', 'cont')}
{rf('Email', 'mail')}
{rf('Plan', 'plan', { options: PLAN_TYPES })}
{rf('Tarifa', 'tarifa', { type: 'number', w: '1 1 140px' })}
{rf('F. Contrato', 'fContrato', { type: 'date', w: '1 1 140px' })}
{rf('Meses Dcto', 'dcto', { type: 'number', w: '1 1 100px' })}
{rf('Min Meses', 'min', { type: 'number', w: '1 1 100px' })}
</div>
<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>

<button className="btn btn-ghost" onClick={() => setModal(null)}>
Cancelar
</button>
<button className="btn btn-primary" onClick={confirmClose}>
Confirmar
</button>
</div>
</>
)}
{(modal.type === 'addSeller' || modal.type === 'editSeller') && (
<>
<h3 style={{ margin: '0 0 18px', color: C.primary, fontSize: 17, fontWeight: 700 }}>
{modal.type === 'addSeller' ? 'Agregar Seller' : 'Editar Seller'}
</h3>
<div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 18 }}>
{rf('Seller', 'seller')}
{modal.type === 'editSeller' ? (
// La llave de la fila no se edita: cambiarla creaba un seller duplicado que seguia cobrando.
<FormField
label="Seller ID"
value={String(form.sellerId || form.sid || '') + (membresias.get(String(form.sid)) ? ' · membresía ' + membresias.get(String(form.sid))!.n : '')}
onChange={() => undefined}
readOnly
w="1 1 120px"
/>
) : (
rf('Seller ID', 'sid', { w: '1 1 120px' })
)}
{rf('Seccion', 'sec', { options: categorias })}
{(form.tipo || 'Full') === 'Full' ? (
rf('KAM', 'kam', { options: kamsCuposCalc.filter((r) => r.gerencia === form.sec).map((r) => r.kam) })
) : (
<div style={{ flex: '1 1 160px', display: 'flex', alignItems: 'flex-end', paddingBottom: 6 }}>
<span style={{ fontSize: 11, color: C.textMuted }}>Sin KAM — Premium/Básico no ocupan cupos</span>
</div>
)}
{modal.type === 'addSeller' &&
(() => {
const id = normalizeSellerId(form.sid);
const existentes = id ? membershipsOf(sellers, id) : [];
if (existentes.length === 0) return null;
return (
<div style={{ flex: '1 1 100%', padding: '9px 12px', background: C.purpleLight, borderRadius: 8, fontSize: 12, color: C.text, lineHeight: 1.5 }}>
<strong>{'Este Seller ID ya existe: '}</strong>
{existentes.map((m) => m.seller + ' · KAM ' + m.kam + ' · ' + m.status).join('; ') + '. '}
{'Al agregar se crea una ' + (existentes.length + 1) + 'ª membresía con el KAM que elijas: se cobra aparte, ocupa un cupo de ese KAM y en el reporte de Cobros va sumada en la misma línea del Seller ID.'}
</div>
);
})()}
{rf('Contacto', 'cont')}
{rf('Email', 'mail')}
{rf('Status', 'status', { options: ['Iniciado', 'Pausa', 'Fuga'] })}
{rf('Tipo', 'tipo', { options: PLAN_TYPES })}
{rf('Tarifa', 'tarifa', { type: 'number', w: '1 1 120px' })}
{rf('F.Contrato', 'fContrato', { type: 'date' })}
{rf('F.Termino', 'fTermino', { type: 'date' })}
{rf('Meses Dcto', 'dcto', { type: 'number', w: '1 1 80px' })}
{rf('Min Meses', 'min', { type: 'number', w: '1 1 80px' })}
{/* ── MULTICUENTA: el KAM solo marca el check y elige rol; % y cupos los deriva la plataforma ── */}
<div style={{ flex: '1 1 100%', padding: '10px 12px', background: C.bgAlt, borderRadius: 8, border: '1px dashed ' + C.border, display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
<label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 700, color: C.text, cursor: 'pointer' }}>
<input
type="checkbox"
checked={!!form.esMulticuenta}
onChange={(e) => {
updateForm('esMulticuenta', e.target.checked);
if (!e.target.checked) updateForm('principalSid', '');
}}
style={{ width: 16, height: 16, accentColor: C.brandDark }}
/>
Multicuenta
</label>
{form.esMulticuenta && (
<div style={{ flex: '1 1 260px' }}>
<label style={{ fontSize: 10, color: C.textMuted, display: 'block', marginBottom: 3, fontWeight: 600, textTransform: 'uppercase' }}>Rol dentro del holding</label>
<select
value={form.principalSid || ''}
onChange={(e) => updateForm('principalSid', e.target.value)}
style={{ width: '100%' }}
>
<option value="">★ Es la cuenta PRINCIPAL (100%)</option>
{principalesDisponibles
.filter((p) => p.sid !== form.sid)
.map((p) => (
<option key={p.sid} value={p.sid}>
{'Asociar a: ' + p.seller + ' (' + p.sid + ')'}
</option>
))}
</select>
</div>
)}
{form.esMulticuenta && (() => {
// El 100% es la tarifa de ESTA cuenta; el % sale de las condiciones del holding (pactadas o generales).
const tarifaForm = Number(form.tarifa) || 0;
if (!form.principalSid) {
return (
<span style={{ fontSize: 11, color: C.textSec }}>
{'Cobrará el 100% de su tarifa (' + fmtFull(Math.round(tarifaForm)) + '/mes).'}
</span>
);
}
const info = mc.bySid.get(form.principalSid);
const n = info ? info.activas : 1;
const yaEsMiembro = mc.bySid.has(form.sid);
const posEst = yaEsMiembro && mc.bySid.get(form.sid)?.pos ? mc.bySid.get(form.sid)!.pos! : n + 1;
const pctEst = getPctForPosition(posEst - 1, mc.cfgOf.get(form.principalSid) || pricingCfg);
return (
<span style={{ fontSize: 11, color: C.textSec }}>
{'Posición estimada: ' + posEst + 'ª → ' + pctEst + '% de su tarifa = ' + fmtFull(Math.round((tarifaForm * pctEst) / 100)) + '/mes (se recalcula sola por F.Contrato y estados). El cupo se parea automáticamente con el KAM elegido.'}
</span>
);
})()}
</div>
</div>
<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
<button className="btn btn-ghost" onClick={() => setModal(null)}>
Cancelar
</button>
<button className="btn btn-primary" onClick={saveSeller}>
{modal.type === 'addSeller' ? 'Agregar' : 'Guardar'}
</button>
</div>
</>
)}
{modal.type === 'editCupos' && (
<>
<h3 style={{ margin: '0 0 8px', color: C.primary, fontSize: 17, fontWeight: 700 }}>
Editar Cupos por KAM
</h3>
<p style={{ fontSize: 12, color: C.textMuted, margin: '0 0 16px' }}>
Los "usados" se calculan automaticamente. Solo edita el cupo total de cada KAM.

</p>
{categorias.map((cat) => {
const kamsCat = kamsCuposCalc.filter((r) => r.gerencia === cat);
if (kamsCat.length === 0) return null;
return (
<div key={cat} style={{ marginBottom: 18 }}>
<div style={{ fontSize: 12, fontWeight: 700, color: C.textSec, marginBottom: 6, textTransform: 'uppercase' }}>{cat}</div>
{kamsCat.map((k) => (
<div key={k.id} style={{ display: 'flex', gap: 12, alignItems: 'center', marginBottom: 8, paddingLeft: 8 }}>
<span style={{ minWidth: 180, fontSize: 13 }}>{k.kam}</span>
<span style={{ fontSize: 11, color: C.textMuted, minWidth: 70 }}>{'Usados: ' + k.usados}</span>
<div style={{ flex: 1 }}>
<label style={{ fontSize: 10, color: C.textMuted }}>Cupo total</label>
<input
type="number"
min={0}
value={form['t_' + k.id] ?? k.total}
onChange={(e) => updateForm('t_' + k.id, e.target.value)}
style={{ width: '100%' }}
/>
</div>
</div>
))}
</div>
);
})}
{kamsCuposCalc.length === 0 && (
<p style={{ fontSize: 13, color: C.textMuted, textAlign: 'center', padding: '20px 0' }}>
No hay KAMs configurados. Primero agrega KAMs en "gestionar KAMs".
</p>
)}
<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 18 }}>
<button className="btn btn-ghost" onClick={() => setModal(null)}>
Cancelar
</button>
<button className="btn btn-primary" onClick={saveCupos}>
Guardar
</button>
</div>
</>
)}
{modal.type === 'manageKams' && (
<>
<h3 style={{ margin: '0 0 8px', color: C.primary, fontSize: 17, fontWeight: 700 }}>
Gestionar KAMs por Categoria
</h3>
<p style={{ fontSize: 12, color: C.textMuted, margin: '0 0 16px' }}>

Agrega o quita KAMs por categoria. Al agregar, se asignan 12 cupos por defecto (editable luego en "editar cupos"). ¿Falta una categoría? Agrégala en "gestionar categorías".
</p>
{categorias.map((cat) => {
const kamsCat = kamsCuposCalc.filter((r) => r.gerencia === cat);
const inputKey = 'newKam_' + cat;
return (
<div key={cat} style={{ marginBottom: 18, paddingBottom: 12, borderBottom: '1px solid ' + C.borderLight }}>
<div style={{ fontSize: 13, fontWeight: 700, color: C.text, marginBottom: 8 }}>{cat}</div>
{kamsCat.length === 0 && (
<div style={{ fontSize: 11, color: C.textMuted, fontStyle: 'italic', marginBottom: 8, paddingLeft: 8 }}>
Sin KAMs asignados.
</div>
)}
{kamsCat.map((k) => (
<div key={k.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 8px', fontSize: 12 }}>
<span>
{k.kam} <span style={{ color: C.textMuted }}>{'(' + k.usados + '/' + k.total + ')'}</span>
</span>
<button
className="btn btn-ghost"
style={{ fontSize: 11, padding: '2px 8px', color: C.danger }}
onClick={() => removeKam({ id: k.id, gerencia: k.gerencia, kam: k.kam })}
>
quitar
</button>
</div>
))}
<div style={{ display: 'flex', gap: 8, marginTop: 8, paddingLeft: 8 }}>
<input
type="text"
placeholder="Nombre nuevo KAM..."
value={form[inputKey] ?? ''}
onChange={(e) => updateForm(inputKey, e.target.value)}
style={{ flex: 1, fontSize: 12 }}
/>
<button
className="btn btn-primary btn-sm"
style={{ fontSize: 11, padding: '4px 10px' }}
onClick={() => {
addKam(cat, String(form[inputKey] ?? ''));
updateForm(inputKey, '');
}}
>
+ agregar
</button>
</div>
</div>

);
})}
<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 18 }}>
<button className="btn btn-primary" onClick={() => setModal(null)}>
Cerrar
</button>
</div>
</>
)}
{modal.type === 'manageCategorias' && (
<>
<h3 style={{ margin: '0 0 8px', color: C.primary, fontSize: 17, fontWeight: 700 }}>
Gestionar Categorías
</h3>
<p style={{ fontSize: 12, color: C.textMuted, margin: '0 0 16px' }}>
Ordenan cupos, KAMs, sellers y prospectos en toda la app. Una categoría nueva queda al final y sin KAMs: asígnaselos en "gestionar KAMs". El nombre no se edita; solo se puede quitar una categoría sin KAMs, sellers ni prospectos.
</p>
{categoriasError && (
<div style={{ fontSize: 11, color: C.warning, fontWeight: 700, marginBottom: 10 }}>
{categoriasError + ' · se muestran las categorías de siempre.'}
</div>
)}
{categorias.map((cat) => {
const uso = usoDeCategoria(cat, { kams: kamsCupos, sellers, prospectos: prospects });
const enUso = categoriaEnUso(uso);
return (
<div key={cat} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '7px 8px', borderBottom: '1px solid ' + C.borderLight, fontSize: 12 }}>
<span>
<span style={{ fontWeight: 700, color: C.text }}>{cat}</span>
<span style={{ color: C.textMuted, fontSize: 11 }}>{' · ' + describirUsoCategoria(uso)}</span>
</span>
<button
className="btn btn-ghost"
style={{ fontSize: 11, padding: '2px 8px', color: enUso ? C.textMuted : C.danger, cursor: enUso ? 'not-allowed' : 'pointer' }}
disabled={enUso}
title={enUso ? 'Tiene ' + describirUsoCategoria(uso) + ': reasigna o quita eso primero' : 'Quitar ' + cat}
onClick={() => removeCategoria(cat)}
>
quitar
</button>
</div>
);
})}
<div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
<input
type="text"
placeholder="Nueva categoría (ej. Internacional SOF)"
maxLength={NOMBRE_CATEGORIA_MAX}
value={form.newCategoria ?? ''}
onChange={(e) => updateForm('newCategoria', e.target.value)}
onKeyDown={(e) => {
if (e.key !== 'Enter' || catSaving) return;
addCategoria(String(form.newCategoria ?? '')).then((ok) => ok && updateForm('newCategoria', ''));
}}
style={{ flex: 1, fontSize: 12 }}
/>
<button
className="btn btn-primary btn-sm"
style={{ fontSize: 11, padding: '4px 10px' }}
disabled={catSaving}
onClick={() => addCategoria(String(form.newCategoria ?? '')).then((ok) => ok && updateForm('newCategoria', ''))}
>
{catSaving ? 'agregando…' : '+ agregar'}
</button>
</div>
<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 18 }}>
<button
className="btn btn-ghost"
onClick={() => {
setForm({});
setModal({ type: 'manageKams' });
}}
>
Ir a gestionar KAMs
</button>
<button className="btn btn-primary" onClick={() => setModal(null)}>
Cerrar
</button>
</div>
</>
)}
{modal.type === 'editMonthCharge' &&
(() => {
const s = modal.data.seller;
const ch = chargeFor(s, modal.data.ym);
const mk = serializeYearMonth(modal.data.ym);
const hasC = s.customDctos && s.customDctos[mk] != null;
return (
<>
<h3 style={{ margin: '0 0 14px', color: C.primary, fontSize: 17, fontWeight: 700 }}>
{'Editar Cobro - ' + formatMonthTitle(modal.data.ym)}
</h3>
<div style={{ fontSize: 13, color: C.textSec, marginBottom: 16 }}>
<strong>{s.seller}</strong> {' (' + s.sellerId + membLabelOf(s) + ')'}
<div style={{ marginTop: 4 }}>{'Tarifa base: ' + fmtFull(s.tarifa)}</div>
<div>
{'Cobro actual: ' +
fmtFull(ch.amount) +
(ch.isDiscount ? ' (dcto)' : '') +
(ch.isCustom ? ' (custom)' : '') +
(ch.active ? '' : ' (fuera del periodo de facturacion)')}
</div>
</div>
<div style={{ flex: '1 1 200px', marginBottom: 16 }}>
<label
style={{
fontSize: 11,
color: C.textMuted,
display: 'block',
marginBottom: 4,
fontWeight: 600,
textTransform: 'uppercase',
}}
>
Monto a cobrar
</label>
<input

type="number"
value={form.customAmount || ''}
onChange={(e) => {
updateForm('customAmount', e.target.value);
updateForm('removeCustom', false);
}}
style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px', borderRadius: 8, fontSize: 13 }}
placeholder={String(s.tarifa)}
/>
</div>
{hasC && (
<div style={{ marginBottom: 16 }}>
<label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: C.textSec, cursor: 'pointer' }}>
<input
type="checkbox"
checked={!!form.removeCustom}
onChange={(e) => updateForm('removeCustom', e.target.checked)}
/>
Eliminar cobro personalizado
</label>
</div>
)}
<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
<button className="btn btn-ghost" onClick={() => setModal(null)}>
Cancelar
</button>
<button className="btn btn-primary" onClick={saveMonthCharge}>
Guardar
</button>
</div>
</>
);
})()}
{modal.type === 'billingReport' &&
(() => {
const period = parseYearMonth(form.billingPeriod);
const closedInfo = period ? closedPeriods.get(serializeYearMonth(period))?.info : undefined;
const closable = !!period && !closedInfo && canClosePeriod(period, today.ym);
return (
<>
<h3 style={{ margin: '0 0 8px', color: C.primary, fontSize: 17, fontWeight: 700 }}>Reporte de Cobros</h3>
<p style={{ fontSize: 12, color: C.textMuted, margin: '0 0 16px' }}>
Genera el CSV del mes elegido y lo envia al canal de Cobros en Teams.
</p>
<div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
<div style={{ flex: '1 1 200px' }}>
<label style={{ fontSize: 11, color: C.textMuted, display: 'block', marginBottom: 4, fontWeight: 600, letterSpacing: '0.3px', textTransform: 'uppercase' }}>
Mes
</label>
<input
type="month"
value={form.billingPeriod || ''}
onChange={(e) => {
updateForm('billingPeriod', e.target.value);
updateForm('billingClose', false);
}}
style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px', borderRadius: 8, fontSize: 13 }}
/>
</div>
</div>
<div style={{ fontSize: 12, color: C.textSec, marginBottom: 14, lineHeight: 1.5 }}>
{!period
? 'Selecciona un mes.'
: closedInfo
? 'Mes cerrado el ' + businessDateOf(closedInfo.closedAt) + (closedInfo.closedBy ? ' por ' + closedInfo.closedBy : '') + '. Se reenvia el snapshot persistido: los montos no se recalculan.'
: 'Mes sin cierre: el reporte se calcula con las condiciones actuales (preliminar).'}
</div>
{period && !closedInfo && (
<div style={{ marginBottom: 16 }}>
<label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: closable ? C.text : C.textMuted, cursor: closable ? 'pointer' : 'default', fontWeight: 600 }}>
<input
type="checkbox"
disabled={!closable}
checked={closable && !!form.billingClose}
onChange={(e) => updateForm('billingClose', e.target.checked)}
/>
Cerrar y congelar el mes
</label>
<div style={{ fontSize: 11, color: C.textMuted, marginTop: 4, paddingLeft: 24 }}>
{closable
? 'Persiste los cobros aplicados; cambios posteriores de sellers, pricing o multicuentas ya no alteran este mes.'
: 'Solo se puede cerrar el mes en curso o el anterior: cerrar meses mas antiguos con el estado de hoy inventaria historia.'}
</div>
</div>
)}
<div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
<button className="btn btn-ghost" onClick={() => setModal(null)}>
Cancelar
</button>
<button className="btn btn-primary" onClick={sendBillingReport} disabled={!period}>
{closable && form.billingClose ? 'Enviar y cerrar' : 'Enviar'}
</button>
</div>
</>
);
})()}
</div>
</div>
)}
<div style={{ maxWidth: 1360, margin: '0 auto', padding: '16px 20px' }}>
{/* HEADER */}
<div
className="header-wrap header-hero"
style={{
display: 'flex',
alignItems: 'center',
justifyContent: 'space-between',
marginBottom: 16,
flexWrap: 'wrap',
gap: 12,
padding: '14px 20px',
borderRadius: 14,
}}
>
<div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
{logoIdx < LOGO_CANDIDATES.length ? (
<img
src={LOGO_CANDIDATES[logoIdx]}
alt="sellers elite"
onError={() => setLogoIdx((i) => i + 1)}
style={{ height: 44, width: 'auto', maxWidth: 160, objectFit: 'contain', flexShrink: 0, display: 'block' }}
/>
) : (
<div className="fb-banderola" style={{ width: 34, height: 50, fontSize: 30, flexShrink: 0 }}>f</div>
)}
<div>
<h1 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: '#fff', letterSpacing: '-0.3px', lineHeight: 1.15 }}>
sellers elite
</h1>
<p style={{ margin: '2px 0 0', fontSize: 11, color: 'rgba(255,255,255,.58)', letterSpacing: '.2px' }}>
programa de membresía · falabella marketplace
<span style={{ color: C.brand, fontWeight: 800, marginLeft: 3 }}>_</span>
</p>
</div>
</div>
<div className="tab-nav" style={{ display: 'flex', gap: 2, background: 'rgba(255,255,255,.07)', padding: 3, borderRadius: 10, border: '1px solid rgba(255,255,255,.09)' }}>
{(([
['dashboard', 'Dashboard'],
['sellers', 'Cobros'],
] as [Tab, string][]).concat(isAdminUser ? ([['admin', 'Admin']] as [Tab, string][]) : [])).map((item) => (
<button
key={item[0]}
onClick={() => setTab(item[0])}
style={{
padding: '7px 16px',
borderRadius: 8,
cursor: 'pointer',
fontSize: 13,
fontWeight: 600,
border: 'none',
fontFamily: 'inherit',
transition: 'all .2s',
background: tab === item[0] ? '#fff' : 'transparent',
color: tab === item[0] ? '#0A0A0A' : 'rgba(255,255,255,.72)',
boxShadow: tab === item[0] ? '0 2px 10px rgba(0,0,0,.35)' : 'none',
}}
>
{item[1]}
</button>
))}
</div>
{/* USER + LOGOUT */}
<div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
{/* === Boton admin: forzar envio reporte cobros === */}
{isAdminUser && (
<button
className="btn btn-sm btn-ondark"
title="Genera y envia el reporte de cobros de un mes al canal de Teams (opcional: cerrar el mes)"
onClick={() => {
setForm({ billingPeriod: serializeYearMonth(today.ym), billingClose: false });
setModal({ type: 'billingReport' });
}}
>
Forzar envio cobros
</button>
)}
{/* ================================================ */}
<div
style={{
display: 'flex',
alignItems: 'center',
gap: 8,
padding: '5px 10px 5px 5px',
borderRadius: 999,
background: 'rgba(255,255,255,.08)',
border: '1px solid rgba(255,255,255,.14)',
maxWidth: 220,
}}
title={user?.email || ''}
>
<div
style={{
width: 26,
height: 26,
borderRadius: '50%',
background: C.brand,
color: '#0A0A0A',
display: 'flex',
alignItems: 'center',
justifyContent: 'center',
fontSize: 12,
fontWeight: 800,
flexShrink: 0,
}}
>
{(user?.email || '?').charAt(0).toUpperCase()}
</div>
<span
style={{
fontSize: 12,
color: 'rgba(255,255,255,.86)',
fontWeight: 600,
overflow: 'hidden',
textOverflow: 'ellipsis',
whiteSpace: 'nowrap',
}}
>
{user?.email || ''}
</span>
</div>
<button
className="btn btn-sm btn-ondark"
onClick={() => {
if (window.confirm('¿Cerrar sesión?')) signOut();
}}
title="Cerrar sesión"
style={{
display: 'flex',
alignItems: 'center',
gap: 4,
fontWeight: 600,
}}
>
⎋ Salir
</button>
</div>
</div>
{/* ═══ HUNTING ═══ */}
{/* ═══ COBROS ═══ */}
{tab === 'sellers' && (
<div className="fi" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
<div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', flex: 1 }}>
{/* Calugas en CUPOS (metrica que manda) con la dotacion de sellers al lado.
    Premium/Basico no ocupan cupo → su caluga sigue en sellers. */}
<KpiCard
label="Total"
value={cupoStats.activos + cupoStats.premSellers + cupoStats.basSellers}
color={C.tertiary}
sub={
<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>
{'cupos · ' + cupoStats.activos + 'F · ' + cupoStats.premSellers + 'P · ' + cupoStats.basSellers + 'B'}
</span>
}
/>
<KpiCard
label="Full Activos (cupos)"
value={cupoStats.activos}
sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>{cupoStats.fullSellers + ' sellers' + (cupoStats.mcFullActivos > 0 ? ' · ' + cupoStats.mcFullActivos + ' MC' : '')}</span>}
color={planC('Full')}
/>
<KpiCard
label="Premium Activos"
value={cupoStats.premSellers}
sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>sellers · sin cupo</span>}
color={planC('Premium')}
/>
<KpiCard
label="Basico Activos"
value={cupoStats.basSellers}
sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>sellers · sin cupo</span>}
color={planC('Basico')}
/>
<KpiCard
label="En Pausa"
value={kpi.pausa}
sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>{cupoStats.pausaRet > 0 ? cupoStats.pausaRet + (cupoStats.pausaRet === 1 ? ' cupo retenido' : ' cupos retenidos') : 'sin cupos retenidos'}</span>}
color={C.warning}
/>
<KpiCard label="Fugas" value={kpi.fug} sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>sellers</span>} color={C.danger} />
<KpiCard label={'Revenue YTD ' + today.ym.year} value={fmt(cobrosSummary.ytd?.total ?? 0)} sub={kpiSub(cobrosSummary.ytd ? breakdownText(cobrosSummary.ytd.byStatus) : '')} color={C.primary} />
<KpiCard label={'Revenue Proyectado ' + today.ym.year} value={fmt(cobrosSummary.window.total)} sub={kpiSub('cierre estimado')} color={C.purple} />
</div>
{/* ── CUPOS REALES + DOTACION POR KAM (click filtra la tabla) ── */}
<CuposPanel
rows={kamsCuposCalc}
sellers={sellers}
mcSids={mc.mcSids}
selectedKam={sKamF}
onSelectKam={setSKamF}
/>
<div className="card" style={{ overflow: 'hidden' }}>

<div className="filter-bar" style={{ padding: '10px 14px', display: 'flex', gap: 10, flexWrap: 'wrap', borderBottom: '1px solid ' + C.border, alignItems: 'center', background: C.bgAlt }}>
<input placeholder="Buscar..." value={sQ} onChange={(e) => setSQ(e.target.value)} style={{ flex: '1 1 140px' }} />
<select value={sCatF} onChange={(e) => setSCatF(e.target.value as any)}>
<option>Todos</option>
{categorias.map((c) => (
<option key={c}>{c}</option>
))}
</select>
<select value={sStatusF} onChange={(e) => setSStatusF(e.target.value as any)}>
<option>Todos</option>
{(['Iniciado', 'Pausa', 'Fuga'] as SellerStatus[]).map((s) => (
<option key={s}>{s}</option>
))}
</select>
<select value={sPlanF} onChange={(e) => setSPlanF(e.target.value as any)}>
<option>Todos</option>
{PLAN_TYPES.map((s) => (
<option key={s}>{s}</option>
))}
</select>
<select value={sKamF} onChange={(e) => setSKamF(e.target.value)} title="Filtrar por KAM">
<option>Todos</option>
{kamFilterOptions.map((k) => (
<option key={k}>{k}</option>
))}
</select>
<button
className="btn btn-primary btn-sm"
style={{ padding: '7px 14px', fontSize: 12 }}
onClick={() => {
setForm({ sec: categorias[0], status: 'Iniciado', tipo: 'Full', tarifa: 990000, min: 6, dcto: 2, _isNew: true, customDctos: {}, esMulticuenta: false, principalSid: '' });
setModal({ type: 'addSeller' });
}}
>
+ Agregar
</button>
<button className="btn btn-ghost btn-sm" onClick={() => {
downloadCSV('cobros_' + today.date + '.csv',
['Seller', 'SID', 'Seccion', 'KAM', 'Status', 'Tipo', 'Tarifa', 'Dcto', 'Min', 'F.Contrato', 'F.Termino', 'Contacto', 'Email'],
filteredSellers.map(function(s) { return [s.seller, s.sellerId, s.sec, s.kam, s.status, s.tipo, String(s.tarifa), String(s.dcto), String(s.min), s.fContrato, s.fTermino, s.cont, s.mail]; })
);
}}>Descargar</button>
</div>
<div
className="sell-head"
style={{
display: 'grid',
gridTemplateColumns: '2fr 1.2fr .8fr .8fr .7fr .7fr .7fr .7fr .4fr',
padding: '8px 14px',
background: C.bgAlt,
fontSize: 10,
color: C.textMuted,

textTransform: 'uppercase',
fontWeight: 700,
borderBottom: '2px solid ' + C.border,
}}
>
<SortHeader label="Seller" sortKey="seller" current={sellSort} onSort={(k) => toggleSort(setSellSort, sellSort, k)} />
<SortHeader label="Seccion" sortKey="sec" current={sellSort} onSort={(k) => toggleSort(setSellSort, sellSort, k)} />
<SortHeader label="Status" sortKey="status" current={sellSort} onSort={(k) => toggleSort(setSellSort, sellSort, k)} />
<SortHeader label="Tipo" sortKey="tipo" current={sellSort} onSort={(k) => toggleSort(setSellSort, sellSort, k)} />
<SortHeader label="Tarifa" sortKey="tarifa" current={sellSort} onSort={(k) => toggleSort(setSellSort, sellSort, k)} />
<SortHeader label="Min" sortKey="min" current={sellSort} onSort={(k) => toggleSort(setSellSort, sellSort, k)} />
<div>Dcto</div>
<SortHeader label="Fecha Contrato" sortKey="fContrato" current={sellSort} onSort={(k) => toggleSort(setSellSort, sellSort, k)} />
<div />
</div>
<div style={{ maxHeight: 500, overflowY: 'auto' }}>
{filteredSellers.map((s) => (
<div
key={s.sid}
className="row-hover sell-row"
style={{
display: 'grid',
gridTemplateColumns: '2fr 1.2fr .8fr .8fr .7fr .7fr .7fr .7fr .4fr',
padding: '10px 14px',
borderBottom: '1px solid ' + C.borderLight,
cursor: 'pointer',
alignItems: 'center',
background: selS?.sid === s.sid ? C.primaryLight : undefined,
}}
onClick={() => setSelS(selS?.sid === s.sid ? null : s)}
>
<div>
<div style={{ fontWeight: 600, fontSize: 13 }}>
{s.seller}
{(() => {
const i = mc.bySid.get(s.sid);
return i ? <McTag info={i} principalName={principalNameOf(s.sid)} /> : null;
})()}
{membTagOf(s.sid)}
</div>
<div style={{ fontSize: 11, color: C.textMuted }}>{s.sellerId + ' - ' + s.cont}</div>
</div>
<div style={{ fontSize: 12, color: C.textSec }}>{s.sec}</div>
<div>
<Pill color={stC(s.status)}>{s.status}</Pill>
</div>
<div style={{ fontSize: 12 }}>
<Pill color={planC(s.tipo)}>{s.tipo}</Pill>
</div>
<div style={{ fontSize: 12, color: C.primary, fontWeight: 700 }}>{fmt(s.tarifa)}</div>
<div style={{ fontSize: 12, color: s.dcto > 0 ? C.purple : C.textMuted }}>{s.dcto > 0 ? s.dcto + 'm' : '-'}</div>
<div style={{ fontSize: 12 }}>{s.min + 'm'}</div>
<div style={{ fontSize: 11, color: C.textSec }}>{s.fContrato || '-'}</div>

<div style={{ display: 'flex', gap: 6 }} onClick={(e) => e.stopPropagation()}>
<span
className="action-icon"
onClick={() => {
setForm({ ...s, _origSid: s.sid });
setModal({ type: 'editSeller' });
}}
>
E
</span>
<span className="action-icon del-icon" onClick={() => deleteSeller(s)}>
X
</span>
</div>
</div>
))}
</div>
</div>
{selS && (
<div className="card fi" style={{ padding: 18 }}>
<h3 style={{ margin: '0 0 6px', color: C.primary, fontSize: 16, fontWeight: 700 }}>{selS.seller}</h3>
<div style={{ fontSize: 12, color: C.textMuted, marginBottom: 12 }}>
{selS.sid +
' - ' +
selS.cont +
' - ' +
selS.mail +
' - ' +
(selS.fContrato || 'N/A') +
(selS.fTermino ? ' Termino: ' + selS.fTermino : '')}
</div>
<div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(140px,1fr))', gap: 8, fontSize: 12 }}>
{[
{ l: 'Seccion', v: selS.sec },
{ l: 'KAM', v: selS.kam },
{ l: 'Plan', v: selS.tipo, c: planC(selS.tipo) },
{ l: 'Tarifa', v: fmtFull(selS.tarifa), c: C.primary },
{ l: 'Dcto', v: selS.dcto + 'm', c: C.purple },
{ l: 'Min', v: selS.min + 'm' },
{ l: 'Status', v: selS.status, c: stC(selS.status) },
].map((it, i2) => (
<div key={i2}>
<span style={{ color: C.textMuted }}>{it.l}:</span> <span style={{ color: it.c || C.text, fontWeight: 600 }}>{it.v}</span>
</div>
))}
</div>

</div>
)}
</div>
)}
{/* ═══ DASHBOARD ═══ */}
{/* ═══ ADMIN ═══ */}
{tab === 'admin' && isAdminUser && (
<div className="fi" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
{/* Encabezado de seccion + sub-navegacion */}
<div className="card" style={{ padding: '14px 18px', display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center' }}>
<div style={{ flex: '1 1 260px' }}>
<h2 style={{ margin: 0, fontSize: 15, fontWeight: 800, color: C.text, letterSpacing: '-.2px' }}>Administración</h2>
<p style={{ margin: '2px 0 0', fontSize: 11, color: C.textMuted }}>
Configuración del programa · visible solo para administradores
</p>
</div>
<div style={{ display: 'flex', gap: 2, background: C.bgAlt, padding: 3, borderRadius: 10, border: '1px solid ' + C.borderLight }}>
{([['cupos', 'Cupos y KAMs'], ['holdings', 'Multicuentas'], ['pricing', 'Reglas generales'], ['avisos', 'Avisos a Teams']] as [AdminSection, string][]).map((it) => (
<button
key={it[0]}
onClick={() => setAdminSection(it[0])}
style={{
padding: '7px 14px',
borderRadius: 8,
cursor: 'pointer',
fontSize: 12,
fontWeight: 700,
border: 'none',
fontFamily: 'inherit',
transition: 'all .2s',
background: adminSection === it[0] ? '#0A0A0A' : 'transparent',
color: adminSection === it[0] ? '#fff' : C.textSec,
}}
>
{it[1]}
</button>
))}
</div>
</div>

{adminSection === 'cupos' && (
<>
<div className="kpi-row" style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
<KpiCard
label="Cupos Totales"
value={cupoStats.total}
color={C.tertiary}
sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>{kamsCuposCalc.length + ' KAMs configurados'}</span>}
/>
<KpiCard
label="Ocupados"
value={cupoStats.ocupados}
color={C.primary}
sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>{cupoStats.activos + ' activos · ' + cupoStats.pausaRet + ' en pausa'}</span>}
/>
<KpiCard
label="Disponibles"
value={Math.max(0, cupoStats.total - cupoStats.ocupados)}
color={cupoStats.total - cupoStats.ocupados > 0 ? C.warning : C.primary}
sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>por asignar</span>}
/>
<KpiCard
label="Ocupación"
value={cupoStats.total > 0 ? Math.round((cupoStats.ocupados / cupoStats.total) * 100) + '%' : '—'}
color={cupoStats.total > 0 && cupoStats.ocupados / cupoStats.total >= 0.83 ? C.primary : cupoStats.total > 0 && cupoStats.ocupados / cupoStats.total >= 0.66 ? C.warning : C.danger}
sub={<span style={{ fontSize: 11, color: C.textMuted, fontWeight: 600 }}>meta ≥ 83%</span>}
/>
</div>
<div className="card" style={{ padding: 18 }}>
<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
<h3 style={{ margin: 0, fontSize: 13, color: C.textSec, fontWeight: 700, textTransform: 'uppercase' }}>
Cupos por Categoria
</h3>
<div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
<span
className="action-icon"
style={{ fontSize: 12 }}
onClick={() => {
setForm({});
setModal({ type: 'manageCategorias' });
}}
title="Agregar o quitar categorías (ej. Internacional SOF)"
>
gestionar categorías
</span>
<span
className="action-icon"
style={{ fontSize: 12 }}
onClick={() => {
setForm({});
setModal({ type: 'manageKams' });
}}
title="Agregar o quitar KAMs por categoria"
>
gestionar KAMs
</span>
<span
className="action-icon"
style={{ fontSize: 12 }}
onClick={() => {

setForm({});
setModal({ type: 'editCupos' });
}}
title="Editar el cupo total de cada KAM"
>
editar cupos
</span>
</div>
</div>
{cuposCalc.map((c, i) => {
const tot = c.total;
const pct = tot > 0 ? (c.u / tot) * 100 : 0;
const expanded = !!expandedGerencias[c.g];
return (
<div key={i} style={{ marginBottom: 10 }}>
<div
style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4, cursor: 'pointer' }}
onClick={() => setExpandedGerencias((prev) => ({ ...prev, [c.g]: !prev[c.g] }))}
>
<span style={{ fontWeight: 600 }}>
<span style={{ display: 'inline-block', width: 12, color: C.textMuted, fontSize: 10 }}>{expanded ? '▼' : '▶'}</span>
{c.g} <span style={{ color: C.textMuted, fontWeight: 400 }}>{'(' + c.kams.length + ' KAM' + (c.kams.length !== 1 ? 's' : '') + ')'}</span>
</span>
<span style={{
color: tot === 0 ? C.textMuted : pct >= 83 ? C.primary : pct >= 66 ? C.warning : C.danger,
fontWeight: 700,
fontSize: 11
}}>
{tot === 0 ? 'sin cupos · asigna KAMs' : c.u + '/' + tot + ' (' + c.d + ' disp)'}
</span>
</div>
<div style={{ height: 6, background: C.bgDark, borderRadius: 3, overflow: 'hidden' }}>
<div
style={{
height: '100%',
borderRadius: 3,
transition: 'width .5s',
width: pct + '%',
background: pct >= 83 ? C.primary : pct >= 66 ? C.warning : C.danger,
}}
/>
</div>
{expanded && (
<div style={{ marginTop: 8, paddingLeft: 14, borderLeft: '2px solid ' + C.borderLight }}>
{c.kams.length === 0 ? (
<div style={{ fontSize: 11, color: C.textMuted, fontStyle: 'italic', padding: '4px 0' }}>
Sin KAMs asignados. Click en "gestionar KAMs" para agregar.

</div>
) : (
c.kams.map((k) => {
const kPct = k.total > 0 ? (k.usados / k.total) * 100 : 0;
return (
<div key={k.id} style={{ marginBottom: 6 }}>
<div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 3 }}>
<span style={{ color: C.textSec }}>{k.kam}</span>
<span style={{ color: kPct >= 83 ? C.primary : kPct >= 66 ? C.warning : C.danger, fontWeight: 600, fontSize: 10 }}>
{k.usados + '/' + k.total + ' (' + k.disp + ' disp)'}
</span>
</div>
<div style={{ height: 4, background: C.bgDark, borderRadius: 2, overflow: 'hidden' }}>
<div
style={{
height: '100%',
borderRadius: 2,
width: kPct + '%',
background: kPct >= 83 ? C.primary : kPct >= 66 ? C.warning : C.danger,
}}
/>
</div>
</div>
);
})
)}
</div>
)}
</div>
);
})}
</div>
<CuposPanel
rows={kamsCuposCalc}
sellers={sellers}
mcSids={mc.mcSids}
selectedKam={'Todos'}
onSelectKam={() => {}}
/>
</>
)}

{adminSection === 'holdings' && (
<HoldingsAdmin
mc={mc}
globalCfg={pricingCfg}
userEmail={user?.email || ''}
show={show}
refreshAll={refreshAll}
today={today}
/>
)}

{adminSection === 'pricing' && (
<AdminTab cfg={pricingCfg} userEmail={user?.email || ''} show={show} refreshAll={refreshAll} />
)}

{adminSection === 'avisos' && <AvisosTeams show={show} />}
</div>
)}
{tab === 'dashboard' && (
<div className="fi" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
<PeriodBar
selection={selection}
viewWindow={viewWindow}
years={availableYears}
counts={monthStatusCounts}
today={today.ym}
onChange={setPeriodSelection}
/>
<div className="kpi-row" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', flex: 1 }}>
{selection.mode === 'calendar' ? (
<>
<KpiCard
label={'Revenue YTD ' + selection.year}
value={dashSummary.ytd && dashSummary.ytd.months > 0 ? fmt(dashSummary.ytd.total) : '—'}
color={C.primary}
sub={dashSummary.ytd && dashSummary.ytd.months > 0 ? kpiSub(breakdownText(dashSummary.ytd.byStatus)) : kpiSub('año futuro')}
/>
<KpiCard
label={(dashSummary.window.byStatus.forecast > 0 ? 'Revenue Proyectado ' : 'Revenue Total ') + selection.year}
value={fmt(dashSummary.window.total)}
color={C.primaryDark}
sub={kpiSub(breakdownText(dashSummary.window.byStatus))}
/>
</>
) : (
<>
<KpiCard
label={'Revenue Rolling ' + selection.length + 'M'}
value={fmt(dashSummary.window.total)}
color={C.primary}
sub={kpiSub(breakdownText(dashSummary.window.byStatus))}
/>
<KpiCard
label="Promedio mensual"
value={fmt(dashSummary.window.months > 0 ? dashSummary.window.total / dashSummary.window.months : 0)}
color={C.primaryDark}
sub={kpiSub(viewWindow.label)}
/>
</>
)}
<KpiCard
label={'Sellers Activos' + nowSuffix}
value={kpi.act}
color={C.tertiary}
sub={
<div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
{PLAN_TYPES.map((p) => (
<span key={p} style={{ fontSize: 11, color: planC(p), fontWeight: 700 }}>
{(kpi.planCounts[p] || 0) + ' ' + p}
</span>
))}
</div>
}
/>
<KpiCard label={'Pipeline' + nowSuffix} value={kpi.pipe} color={C.purple} />
</div>
{/* STACKED HISTOGRAM */}
<div className="card" style={{ padding: 18 }}>
<div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
<h3 style={{ margin: 0, fontSize: 13, color: C.textSec, fontWeight: 700, textTransform: 'uppercase' }}>
{(chartMode === 'monthly' ? 'Ingresos Mensuales por Servicio · ' : 'Ingresos Acumulados por Servicio · ') + viewWindow.label}
</h3>
<SegmentedToggle value={chartMode} options={CHART_MODE_OPTIONS} onChange={setChartMode} />
</div>
<div className="chart-scroll">
<div className="chart-scroll-inner" style={{ minWidth: 520 }}>
<ResponsiveContainer width="100%" height={280}>
<BarChart data={histogramData} margin={{ top: 20, right: 8, left: 0, bottom: 0 }}>
<XAxis dataKey="name" tick={{ fill: C.textSec, fontSize: 11 }} axisLine={false} tickLine={false} interval={0} />
<YAxis tick={{ fill: C.textMuted, fontSize: 9 }} axisLine={false} tickLine={false} tickFormatter={(v: any) => fmt(Number(v))} />
<Tooltip
contentStyle={{ background: C.bgCard, border: '1px solid ' + C.border, borderRadius: 10, fontSize: 12 }}
formatter={(v: any, name: any) => [fmtFull(Number(v)), String(name ?? '')]}
/>
{PLAN_TYPES.map((plan) => {
const isFirst = plan === 'Full';

const isTop = plan === PLAN_TYPES[PLAN_TYPES.length - 1];
return (
<Bar key={plan} dataKey={plan} stackId="a" radius={isTop ? [4, 4, 0, 0] : undefined}>
{histogramData.map((entry, idx) => (
<Cell key={idx} fill={barFill(plan, entry.status)} fillOpacity={barOpacity(entry.status)} />
))}
{isFirst && (
<LabelList position="top" content={(props: any) => { const { x, y, width, height, index } = props; const d = histogramData[index]; if (!d || !d.total || !d.Full) return null; var pxPerUnit = height / d.Full; var offset = ((d.Premium || 0) + (d.Basico || 0)) * pxPerUnit; return (<text x={x + width / 2} y={y - offset - 6} textAnchor="middle" fontSize={9} fontWeight={700} fill="#5A6473">{fmt(d.total)}</text>); }} />
)}
</Bar>
);
})}
</BarChart>
</ResponsiveContainer>
</div>
</div>
<div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, marginTop: 8 }}>
<div style={{ display: 'flex', gap: 16 }}>
{PLAN_TYPES.map((p) => (
<div key={p} style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>
<span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: PLAN_COLORS[p] }} />
<span>{p}</span>
</div>
))}
</div>
<div style={{ display: 'flex', gap: 16 }}>
<div style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
<span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: C.primary }} />
<span style={{ color: C.textSec }}>Real (mes cerrado)</span>
</div>
<div style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
<span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: C.primary, opacity: COMPUTED_BAR_OPACITY }} />
<span style={{ color: C.textSec }}>Actual / estimado (sin cierre)</span>
</div>
<div style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
<span style={{ display: 'inline-block', width: 12, height: 12, borderRadius: 3, background: PLAN_COLORS_LIGHT.Full, border: '1px dashed ' + C.textMuted }} />
<span style={{ color: C.textSec }}>Proyectado</span>
</div>
</div>
</div>
</div>
{/* Cards */}
<div className="grid-3" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14 }}>
<div className="card" style={{ padding: 18 }}>
<h3 style={{ margin: '0 0 12px', fontSize: 13, color: C.textSec, fontWeight: 700, textTransform: 'uppercase' }}>
{'Ingresos por Categoria' + (focusMonth ? ' · ' + formatMonthTitle(focusMonth.ym) : '')}
</h3>
<ResponsiveContainer width="100%" height={200}>
<BarChart data={revByCategory}>
<XAxis dataKey="name" tick={{ fill: C.textMuted, fontSize: 9 }} axisLine={false} tickLine={false} />

<YAxis tick={{ fill: C.textMuted, fontSize: 9 }} axisLine={false} tickLine={false} tickFormatter={(v: any) => fmt(Number(v))} />
<Tooltip contentStyle={{ background: C.bgCard, border: '1px solid ' + C.border, borderRadius: 10, fontSize: 12 }} formatter={(v: any) => fmtFull(Number(v))} />
<Bar dataKey="revenue" radius={[6, 6, 0, 0]} fill={C.primary} fillOpacity={0.85}>
<LabelList dataKey="revenue" position="top" formatter={(v: any) => fmt(Number(v))} style={{ fontSize: 9, fontWeight: 700, fill: C.textSec }} />
</Bar>
</BarChart>
</ResponsiveContainer>
</div>
<div className="card" style={{ padding: 18 }}>
<h3 style={{ margin: '0 0 12px', fontSize: 13, color: C.textSec, fontWeight: 700, textTransform: 'uppercase' }}>
{'Ingresos por Plan' + (focusMonth ? ' · ' + formatMonthTitle(focusMonth.ym) : '')}
</h3>
<ResponsiveContainer width="100%" height={200}>
<PieChart>
<Pie
data={planRevDist}
cx="50%"
cy="50%"
innerRadius={40}
outerRadius={65}
dataKey="value"
label={(props: any) => {
var RADIAN = Math.PI / 180;
var cx2 = props.cx; var cy2 = props.cy;
var midAngle = props.midAngle;
var outerRadius2 = props.outerRadius;
var x = cx2 + (outerRadius2 + 16) * Math.cos(-midAngle * RADIAN);
var y = cy2 + (outerRadius2 + 16) * Math.sin(-midAngle * RADIAN);
return (<text x={x} y={y} textAnchor={x > cx2 ? 'start' : 'end'} dominantBaseline="central" fontSize={10} fontWeight={700} fill={C.textSec}>{props.name + ' ' + fmt(props.value)}</text>);
}}
labelLine={{ stroke: C.textMuted, strokeWidth: 1 }}
>
{planRevDist.map((d, i) => (
<Cell key={i} fill={d.fill} />
))}
</Pie>
<Tooltip contentStyle={{ background: C.bgCard, border: '1px solid ' + C.border, borderRadius: 10, fontSize: 12 }} formatter={(v: any) => fmtFull(Number(v))} />
</PieChart>
</ResponsiveContainer>
</div>
<div className="card" style={{ padding: 18 }}>
<h3 style={{ margin: '0 0 12px', fontSize: 13, color: C.textSec, fontWeight: 700, textTransform: 'uppercase' }}>
{'Status Sellers' + nowSuffix}
</h3>
<ResponsiveContainer width="100%" height={200}>
<PieChart>

<Pie
data={statusDist}
cx="50%"
cy="50%"
innerRadius={40}
outerRadius={65}
dataKey="value"
label={(props: any) => {
var RADIAN = Math.PI / 180;
var cx2 = props.cx; var cy2 = props.cy;
var midAngle = props.midAngle;
var outerRadius2 = props.outerRadius;
var x = cx2 + (outerRadius2 + 16) * Math.cos(-midAngle * RADIAN);
var y = cy2 + (outerRadius2 + 16) * Math.sin(-midAngle * RADIAN);
return (<text x={x} y={y} textAnchor={x > cx2 ? 'start' : 'end'} dominantBaseline="central" fontSize={10} fontWeight={700} fill={C.textSec}>{props.name + ' (' + props.value + ')'}</text>);
}}
labelLine={{ stroke: C.textMuted, strokeWidth: 1 }}
>
{statusDist.map((d, i) => (
<Cell key={i} fill={d.fill} />
))}
</Pie>
<Tooltip contentStyle={{ background: C.bgCard, border: '1px solid ' + C.border, borderRadius: 10, fontSize: 12 }} />
</PieChart>
</ResponsiveContainer>
</div>
</div>
{/* Resumen */}
<div className="card" style={{ overflow: 'hidden' }}>
<div style={{ padding: '12px 16px', borderBottom: '1px solid ' + C.border, background: C.bgAlt, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
<h3 style={{ margin: 0, fontSize: 13, color: C.textSec, fontWeight: 700, textTransform: 'uppercase' }}>
{'Resumen Ingresos ' + viewWindow.label}
</h3>
<button className="btn btn-ghost btn-sm" onClick={() => {
const t = summaryCsvTable(monthlyTotalsBy(dashLedger, 'tipo', PLAN_TYPES), PLAN_TYPES, monthLabels);
downloadCSV(periodFileName('resumen_ingresos', viewWindow), t.headers, t.rows);
}}>Descargar</button>
</div>
<div style={{ overflowX: 'auto' }}>
<table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, minWidth: 900 }}>
<thead>
<tr style={{ background: C.bgAlt, borderBottom: '2px solid ' + C.border }}>

<th style={{ padding: '8px 14px', textAlign: 'left', fontWeight: 700, fontSize: 10, color: C.textMuted }}>Plan</th>
{monthColumns.map((m) => (
<th key={m.key} title={m.title} style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 700, fontSize: 10, color: C.textMuted, background: m.isCurrent ? C.primaryBg : undefined }}>
{m.label}
</th>
))}
<th style={{ padding: '8px 14px', textAlign: 'right', fontWeight: 700, fontSize: 10, color: C.textMuted, background: C.primaryBg }}>
Total
</th>
</tr>
</thead>
<tbody>
{PLAN_TYPES.map((plan) => {
const pc = PLAN_COLORS[plan];
return (
<tr key={plan} style={{ borderBottom: '1px solid ' + C.borderLight }}>
<td style={{ padding: '8px 14px', fontWeight: 600, color: pc }}>{plan}</td>
{monthlyBreakdown.map((m, i) => (
<td key={i} style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 500 }}>
{(m[plan] || 0) > 0 ? fmt(m[plan]) : '-'}
</td>
))}
<td style={{ padding: '8px 14px', textAlign: 'right', fontWeight: 700, color: pc, background: C.primaryBg }}>
{fmt(monthlyBreakdown.reduce((s, m) => s + (m[plan] || 0), 0))}
</td>
</tr>
);
})}
<tr style={{ background: C.primaryBg, borderTop: '2px solid ' + C.primary }}>
<td style={{ padding: '8px 14px', fontWeight: 800, color: C.primaryDark }}>TOTAL</td>
{monthlyBreakdown.map((m, i) => (
<td key={i} style={{ padding: '8px 6px', textAlign: 'right', fontWeight: 700, color: C.primaryDark }}>
{m.total > 0 ? fmt(m.total) : '-'}
</td>
))}
<td style={{ padding: '8px 14px', textAlign: 'right', fontWeight: 800, color: C.primaryDark, fontSize: 13 }}>
{fmtFull(windowRev)}
</td>
</tr>
<tr>
<td style={{ padding: '5px 14px', fontSize: 9.5, fontWeight: 700, color: C.textMuted, textTransform: 'uppercase' }}>Estado</td>
{monthColumns.map((m) => (
<td key={m.key} title={m.title} style={{ padding: '5px 6px', textAlign: 'right', fontSize: 9.5, fontWeight: 700, color: m.status === 'closed' ? C.primaryDark : m.status === 'estimated' ? C.warning : C.textMuted }}>
{MONTH_STATUS_LABEL[m.status]}
</td>
))}
<td />
</tr>
</tbody>
</table>
</div>
</div>
{/* DETALLE DE COBROS — una tabla por plan, meses = ventana seleccionada */}
{([
['Full', detailFull, C.primary, 'Full'],
['Premium', detailPremium, C.purple, 'sellers'],
['Basico', detailBasico, C.purple, 'sellers'],
] as [SellerPlan, DetailGroup<Seller>[], string, string][]).map(([plan, groups, groupColor, countNoun]) => (
<CobrosDetailTable
key={plan}
title={'Detalle de Cobros - ' + plan}
planPill={<Pill color={PLAN_COLORS[plan]}>{plan}</Pill>}
groupColor={groupColor}
countNoun={countNoun}
expandLabel={'Expandir ' + plan}
collapseLabel={'Contraer ' + plan}
groups={groups}
months={monthColumns}
isExpanded={(g) => isDetailExpanded(plan, g)}
onToggle={(g) => toggleDetail(plan, g)}
onExpandAll={() => setDetailGroups(plan, groups.map((g) => g.key), true)}
onCollapseAll={() => setDetailGroups(plan, groups.map((g) => g.key), false)}
onDownload={() => downloadDetailCsv(plan, groups)}
renderTags={(row) => (
<>
{row.seller && membTagOf(row.sid)}
{row.status === 'Fuga' && <span style={{ marginLeft: 4, fontSize: 9, color: C.danger, fontWeight: 700 }}>FUGA</span>}
{row.status === 'Pausa' && <span style={{ marginLeft: 4, fontSize: 9, color: C.warning, fontWeight: 700 }}>PAUSA</span>}
{!row.seller && (
<span style={{ marginLeft: 4, fontSize: 9, color: C.textMuted, fontWeight: 700 }} title="Ya no existe en sellers; se muestra desde un mes cerrado">
HISTÓRICO
</span>
)}
{(() => {
const i = row.seller ? mc.bySid.get(row.sid) : undefined;
return i ? <McTag info={i} principalName={principalNameOf(row.sid)} maxName={165} /> : null;
})()}
</>
)}
onEditCell={openMonthCharge}
/>
))}
{/* Funnel + Categories */}
<div className="grid-2" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
<div className="card" style={{ padding: 18 }}>
<h3 style={{ margin: '0 0 12px', fontSize: 13, color: C.textSec, fontWeight: 700, textTransform: 'uppercase' }}>{'Funnel' + nowSuffix}</h3>
<ResponsiveContainer width="100%" height={220}>
<BarChart data={funnel}>
<XAxis dataKey="name" tick={{ fill: C.textSec, fontSize: 10 }} axisLine={false} tickLine={false} />
<YAxis tick={{ fill: C.textMuted, fontSize: 10 }} axisLine={false} tickLine={false} />
<Tooltip contentStyle={{ background: C.bgCard, border: '1px solid ' + C.border, borderRadius: 10, fontSize: 12 }} />
<Bar dataKey="count" radius={[6, 6, 0, 0]}>
{funnel.map((e, i) => (
<Cell key={i} fill={e.fill} fillOpacity={0.85} />
))}
</Bar>

</BarChart>
</ResponsiveContainer>
</div>
<div className="card" style={{ padding: 18 }}>
<h3 style={{ margin: '0 0 12px', fontSize: 13, color: C.textSec, fontWeight: 700, textTransform: 'uppercase' }}>
{'Sellers por Gerencia' + nowSuffix}
</h3>
{categorias.map((cat) => {
const count = sellers.filter((s) => s.sec === cat).length;
const act = sellers.filter((s) => s.sec === cat && s.status === 'Iniciado').length;
const rev = sellers.filter((s) => s.sec === cat && s.status === 'Iniciado').reduce((sum, s) => sum + s.tarifa, 0);
return (
<div key={cat} style={{ marginBottom: 10 }}>
<div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
<span style={{ fontWeight: 600 }}>{cat}</span>
<span style={{ color: C.textMuted, fontSize: 11 }}>{count + ' sellers - ' + act + ' activos - ' + fmt(rev)}</span>
</div>
<div style={{ height: 6, background: C.bgDark, borderRadius: 3, overflow: 'hidden' }}>
<div
style={{
height: '100%',
borderRadius: 3,
transition: 'width .5s',
width: (sellers.length > 0 ? (count / sellers.length) * 100 : 0) + '%',
background: C.primary,
}}
/>
</div>
</div>
);
})}
</div>
</div>
</div>
)}
</div>
</div>
);
}
export default function App() {
return (
<AuthGate>
<AppInner />
</AuthGate>
);
}
