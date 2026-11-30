# supabase/

Backend versionado de Sellers Elite. Hasta ahora las Edge Functions y el schema
vivian solo en el proyecto Supabase; aqui queda lo que cambio con la
arquitectura temporal (años, YTD, rolling, cierres de mes).

| Ruta | Que es |
|---|---|
| `functions/_shared/period.ts` | Modelo temporal unico (`YearMonth`, `'YYYY-MM'`, ventanas, "hoy" en `America/Santiago`). Lo importan el frontend y las Edge Functions. |
| `functions/_shared/billing.ts` | Motor de cobro unico: dashboard y reporte de Cobros calculan con el mismo codigo. |
| `functions/send-monthly-billing-report/` | Reporte de cobros: usa el motor compartido, lee/escribe snapshots de cierre. |
| `functions/send-seller-notification/` | Avisos de sellers (nuevo en Cobros, fuga, pausa, reactivacion) a los canales de Data y Soporte. No repite el mismo aviso dentro de 5 minutos. |
| `migrations/20260926000000_billing_period_snapshots.sql` | Tablas de cierre mensual inmutable. **No se ha ejecutado en ningun entorno.** |
| `migrations/20261022160000_avisos_sin_duplicados.sql` | Reserva de avisos para no publicarlos dos veces. Aplicada (oct-2026). |
| `migrations/20261022170000_avisos_teams_editables.sql` | URLs de los webhooks editables desde Admin. Aplicada (oct-2026). |
| `migrations/20261103160000_segunda_membresia.sql` | Columna `seller_id` (Seller ID real) para membresias multiples, con formato validado. Aplicada (nov-2026). |
| `migrations/20261127140000_categorias_configurables.sql` | Tabla `categorias`: las categorias (gerencias) dejan de estar fijas en el codigo y se agregan desde Admin. En Supabase: `elite_categorias_configurables` (nov-2026). Sin ella la app usa las 5 de siempre. |

## Categorias

Las categorias (Electro, Muebles/Hogar, Cat Dig, Moda, Belleza/Calzado, Internacional SOF…) viven en
`public.categorias` (`nombre`, `orden`). Se gestionan en **Admin › Cupos y KAMs › gestionar categorías**.

- Una categoria nueva queda al final y sin KAMs: se asignan en **gestionar KAMs** (12 cupos por defecto) y se ajustan en **editar cupos**.
- Los datos guardan el nombre como texto (`sellers.seccion`, `prospects.categoria`, `kams_cupos.gerencia`), por eso el nombre no se edita.
- Solo se quita una categoria sin KAMs, sellers (en cualquier estado) ni prospectos. La base tambien lo impide (trigger `categorias_proteger_en_uso`).
- Leen los usuarios de `allowed_emails`; agregan y quitan solo los de `se_privado.admins`.
- Si la tabla no responde, la app usa las 5 de siempre (`CATEGORIAS_BASE` en `src/lib/categorias.ts`).

## Avisos a Teams

Las URLs de los webhooks (Data, Soporte y reporte de Cobros) se cambian en **Admin › Avisos a Teams**.
Se guardan en `se_privado.ajustes` (esquema que la API no expone) y la pantalla solo muestra el dominio.
Si no hay URL guardada desde la app, las funciones usan los secretos `TEAMS_WEBHOOK_DATA`,
`TEAMS_WEBHOOK_SOPORTE` y `TEAMS_WEBHOOK_COBROS`. Solo se aceptan destinos de Microsoft.
Pueden editarlas los correos de `se_privado.admins` (ademas de `ADMIN_EMAILS` en `src/App.tsx`,
que muestra la pestaña Admin).

## Semantica de un mes

| Estado | Cuando | De donde sale el dato |
|---|---|---|
| **Real** | el mes tiene cierre (`billing_periods`) | snapshot persistido; nunca se recalcula |
| **Actual** | mes en curso sin cierre | motor con condiciones vigentes |
| **Estimado** | mes pasado sin cierre (todo lo anterior al primer cierre) | motor con condiciones **actuales**: puede no coincidir con lo facturado |
| **Proyeccion** | mes futuro | motor con condiciones vigentes |

## Reglas del motor (`_shared/billing.ts`)

- Factura el mes M si `f_contrato < M-25` y (`f_termino` vacio o `f_termino ≥ M-25`).
- Sin `f_contrato`, o Fuga sin `f_termino`: no factura (la app exige F.Termino al marcar Fuga).
- `custom_dctos['YYYY-MM']` reemplaza el monto de ese mes (dentro de la ventana).
- Individual: `tarifa`; los primeros `dcto` meses desde el mes calendario del contrato a `tarifa × 0,424412189118071`. Pausa factura.
- Multicuenta: `tarifa` de la cuenta × % de su posicion en el holding. Las condiciones del holding (congeladas si existen, si no las generales) solo definen los %; desde el motor 2.3.0 (nov-2026) el 100% es la tarifa puesta a cada seller y la "tarifa base" del holding ya no entra al cobro (queda como referencia para simular en Admin). Una cuenta con tarifa 0 no paga en ninguna posicion. Cada cuenta lleva su propia promo: en sus primeros `dcto` meses paga su monto de escalera × 0,424412189118071 (la principal al 100% con tarifa $990.000 paga $420.168 neto, igual que un individual; una cuenta al 0% sigue en $0). Pausa/Fuga no facturan.
- Bruto = neto × 1,19.
- CSV del reporte: en multicuenta, `Monto Neto` = tarifa de la cuenta y `Descuento` = lo que descuenta la escalera (2ª cuenta al 0%: `990000,990000,0,0`).
- CSV del reporte: **una linea por Seller ID**. Las membresias de un mismo seller se suman (lista, descuento y neto) y el bruto se calcula sobre el neto total.

## Membresias (mismo seller, dos KAMs)

Un seller puede pagar el servicio mas de una vez para tener mas de un KAM.

- Cada membresia es una fila de `sellers`: la 1ª tiene `sid` = Seller ID; las siguientes `<Seller ID>-2`, `-3`... `seller_id` guarda el Seller ID real en todas.
- Cada membresia tiene su KAM, seccion, tarifa, contrato y promo, se cobra sola y ocupa un cupo de su KAM.
- En la app: **+ Agregar** con un Seller ID que ya existe ofrece crear la membresia siguiente (solo plan Full, otro KAM, no multicuenta). Antes, eso reemplazaba la fila existente sin avisar.
- El Seller ID se guarda sin espacios y en mayuscula, y no se edita despues de creado (cambiarlo creaba una fila nueva y la vieja seguia cobrando).
- Avisos a Teams (Looker y Salesforce): van por seller, no por membresia. Una membresia extra no pide crear cuentas, y pausar o dar de baja una no corta el acceso si otra sigue activa.
- KPIs de sellers (activos, pausa, fugas) cuentan cada Seller ID una vez; cupos y revenue van por membresia.

## Despliegue

Vercel publica solo el frontend. Las Edge Functions `send-monthly-billing-report` y
`send-seller-notification` las despliega el workflow `.github/workflows/deploy-edge-functions.yml` en cada
push a `main` que toque `supabase/functions/`: corre los tests y despliega
desde el mismo commit, asi frontend y reporte calculan con el mismo motor.

**Configuracion (una vez):** en GitHub → Settings → Secrets and variables →
Actions, crear `SUPABASE_ACCESS_TOKEN` (token personal de Supabase) y
`SUPABASE_PROJECT_ID` (ref del proyecto). Para desplegar sin hacer push:
pestaña Actions → "Deploy Edge Functions" → Run workflow.

**Como verificar que corre la version correcta:**

- La tarjeta de Teams muestra `Motor de cobro: vX.Y.Z`; debe ser igual a
  `BILLING_ENGINE_VERSION` en `_shared/billing.ts`.
- La app manda su version en cada pedido. Si la funcion es de otra version
  responde 409 y no envia nada. Si es una funcion antigua que no informa
  version, la app muestra una alerta: ese reporte no es valido.
- Subir `BILLING_ENGINE_VERSION` en cada cambio de reglas o del formato del CSV.

**Migracion de cierres** (`migrations/`): sigue manual. Revisarla y aplicarla
primero en un branch/staging, luego en produccion (SQL Editor o
`supabase db push`). Es aditiva. Sin ella la app y el reporte funcionan igual y
tratan todos los meses como "sin cierre" (no se puede cerrar un mes).

### Incidente oct-2026 (por que esto ya no es manual)

Desde el merge del 28-sep la app calculaba con este motor, pero la funcion
desplegada seguia siendo la de mayo (v11): cobraba la `tarifa` de cada cuenta
sin escalera multicuenta. El reporte cobro $990.000 a secundarias que debian ir
en $0 (holdings con condiciones pactadas cuyas secundarias tenian tarifa
cargada). Ademas, cada reenvio sobrescribia el CSV del mes: ahora cada envio
queda tambien en `YYYY/envios/` y el link de Teams apunta a esa copia.

Secret opcional: `BILLING_CLOSE_ALLOWED_EMAILS` (emails separados por coma que
pueden cerrar meses). Sin definir, cualquier usuario autenticado puede cerrar
desde la Edge Function; en la UI el boton solo lo ven los `ADMIN_EMAILS`.

## Cerrar un mes

Admin → boton **Forzar envio cobros** → elegir mes → marcar **Cerrar y congelar
el mes**. Solo se puede cerrar el mes en curso o el anterior (cerrar meses mas
antiguos con el estado de hoy inventaria historia). Reenviar un mes cerrado
regenera el CSV desde el snapshot, con los mismos montos.

Payload del endpoint: `{ year, month, close?: boolean, forceMode?: 'manual' | 'cron' }`.
Sin `year`/`month` usa el mes en curso en hora de Chile (solo pensado para el cron).

### Cron automatico (opcional)

El export no muestra `pg_cron` ni `pg_net` instalados, asi que el envio
automatico del dia 24 que menciona el codigo original probablemente no existe.
Si se quiere, con ambas extensiones habilitadas:

```sql
-- Cierra y envia el mes en curso el dia 24 a las 13:00 UTC (09:00 de Chile en invierno, 10:00 en verano).
select cron.schedule(
  'cierre-cobros-mensual',
  '0 13 24 * *',
  $$ select net.http_post(
       url     := 'https://<project-ref>.supabase.co/functions/v1/send-monthly-billing-report',
       headers := jsonb_build_object('Content-Type', 'application/json',
                                     'Authorization', 'Bearer ' || '<service-role-key>'),
       body    := jsonb_build_object('close', true, 'forceMode', 'cron')
     ) $$
);
```

Guardar la service-role key en Vault en vez de dejarla en el comando.

## Reabrir un mes (excepcional)

Los triggers bloquean UPDATE/DELETE. Para corregir un cierre erroneo:

```sql
begin;
set local app.billing_reopen = 'on';
delete from public.billing_period_lines where period = '2026-09';
delete from public.billing_periods      where period = '2026-09';
commit;
```

Luego volver a cerrar el mes desde la app (solo si es el mes en curso o el anterior).
