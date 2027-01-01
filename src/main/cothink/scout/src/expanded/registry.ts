import { CoreDigestModule, coreDigestDiagnostics } from './core-digest';
import { CoreDossierModule, coreDossierDiagnostics } from './core-dossier';
import { CoreLedgerModule, coreLedgerDiagnostics } from './core-ledger';
import { CoreLensModule, coreLensDiagnostics } from './core-lens';
import { CoreMapModule, coreMapDiagnostics } from './core-map';
import { CorePassModule, corePassDiagnostics } from './core-pass';
import { CoreProbeModule, coreProbeDiagnostics } from './core-probe';
import { CoreReconModule, coreReconDiagnostics } from './core-recon';
import { CoreRefreshModule, coreRefreshDiagnostics } from './core-refresh';
import { CoreSweepModule, coreSweepDiagnostics } from './core-sweep';
import { CoreTraceModule, coreTraceDiagnostics } from './core-trace';
import { CoreVerifyModule, coreVerifyDiagnostics } from './core-verify';
import { DailyDigestModule, dailyDigestDiagnostics } from './daily-digest';
import { DailyDossierModule, dailyDossierDiagnostics } from './daily-dossier';
import { DailyLedgerModule, dailyLedgerDiagnostics } from './daily-ledger';
import { DailyLensModule, dailyLensDiagnostics } from './daily-lens';
import { DailyMapModule, dailyMapDiagnostics } from './daily-map';
import { DailyPassModule, dailyPassDiagnostics } from './daily-pass';
import { DailyProbeModule, dailyProbeDiagnostics } from './daily-probe';
import { DailyReconModule, dailyReconDiagnostics } from './daily-recon';
import { DailyRefreshModule, dailyRefreshDiagnostics } from './daily-refresh';
import { DailySweepModule, dailySweepDiagnostics } from './daily-sweep';
import { DailyTraceModule, dailyTraceDiagnostics } from './daily-trace';
import { DailyVerifyModule, dailyVerifyDiagnostics } from './daily-verify';
import { DeepDigestModule, deepDigestDiagnostics } from './deep-digest';
import { DeepDossierModule, deepDossierDiagnostics } from './deep-dossier';
import { DeepLedgerModule, deepLedgerDiagnostics } from './deep-ledger';
import { DeepLensModule, deepLensDiagnostics } from './deep-lens';
import { DeepMapModule, deepMapDiagnostics } from './deep-map';
import { DeepPassModule, deepPassDiagnostics } from './deep-pass';
import { DeepProbeModule, deepProbeDiagnostics } from './deep-probe';
import { DeepReconModule, deepReconDiagnostics } from './deep-recon';
import { DeepRefreshModule, deepRefreshDiagnostics } from './deep-refresh';
import { DeepSweepModule, deepSweepDiagnostics } from './deep-sweep';
import { DeepTraceModule, deepTraceDiagnostics } from './deep-trace';
import { DeepVerifyModule, deepVerifyDiagnostics } from './deep-verify';
import { EdgeDigestModule, edgeDigestDiagnostics } from './edge-digest';
import { EdgeDossierModule, edgeDossierDiagnostics } from './edge-dossier';
import { EdgeLedgerModule, edgeLedgerDiagnostics } from './edge-ledger';
import { EdgeLensModule, edgeLensDiagnostics } from './edge-lens';
import { EdgeMapModule, edgeMapDiagnostics } from './edge-map';
import { EdgePassModule, edgePassDiagnostics } from './edge-pass';
import { EdgeProbeModule, edgeProbeDiagnostics } from './edge-probe';
import { EdgeReconModule, edgeReconDiagnostics } from './edge-recon';
import { EdgeRefreshModule, edgeRefreshDiagnostics } from './edge-refresh';
import { EdgeSweepModule, edgeSweepDiagnostics } from './edge-sweep';
import { EdgeTraceModule, edgeTraceDiagnostics } from './edge-trace';
import { EdgeVerifyModule, edgeVerifyDiagnostics } from './edge-verify';
import { EveningDigestModule, eveningDigestDiagnostics } from './evening-digest';
import { EveningDossierModule, eveningDossierDiagnostics } from './evening-dossier';
import { EveningLedgerModule, eveningLedgerDiagnostics } from './evening-ledger';
import { EveningLensModule, eveningLensDiagnostics } from './evening-lens';
import { EveningMapModule, eveningMapDiagnostics } from './evening-map';
import { EveningPassModule, eveningPassDiagnostics } from './evening-pass';
import { EveningProbeModule, eveningProbeDiagnostics } from './evening-probe';
import { EveningReconModule, eveningReconDiagnostics } from './evening-recon';
import { EveningRefreshModule, eveningRefreshDiagnostics } from './evening-refresh';
import { EveningSweepModule, eveningSweepDiagnostics } from './evening-sweep';
import { EveningTraceModule, eveningTraceDiagnostics } from './evening-trace';
import { EveningVerifyModule, eveningVerifyDiagnostics } from './evening-verify';
import { GentleDigestModule, gentleDigestDiagnostics } from './gentle-digest';
import { GentleDossierModule, gentleDossierDiagnostics } from './gentle-dossier';
import { GentleLedgerModule, gentleLedgerDiagnostics } from './gentle-ledger';
import { GentleLensModule, gentleLensDiagnostics } from './gentle-lens';
import { GentleMapModule, gentleMapDiagnostics } from './gentle-map';
import { GentlePassModule, gentlePassDiagnostics } from './gentle-pass';
import { GentleProbeModule, gentleProbeDiagnostics } from './gentle-probe';
import { GentleReconModule, gentleReconDiagnostics } from './gentle-recon';
import { GentleRefreshModule, gentleRefreshDiagnostics } from './gentle-refresh';
import { GentleSweepModule, gentleSweepDiagnostics } from './gentle-sweep';
import { GentleTraceModule, gentleTraceDiagnostics } from './gentle-trace';
import { GentleVerifyModule, gentleVerifyDiagnostics } from './gentle-verify';
import { InnerDigestModule, innerDigestDiagnostics } from './inner-digest';
import { InnerDossierModule, innerDossierDiagnostics } from './inner-dossier';
import { InnerLedgerModule, innerLedgerDiagnostics } from './inner-ledger';
import { InnerLensModule, innerLensDiagnostics } from './inner-lens';
import { InnerMapModule, innerMapDiagnostics } from './inner-map';
import { InnerPassModule, innerPassDiagnostics } from './inner-pass';
import { InnerProbeModule, innerProbeDiagnostics } from './inner-probe';
import { InnerReconModule, innerReconDiagnostics } from './inner-recon';
import { InnerRefreshModule, innerRefreshDiagnostics } from './inner-refresh';
import { InnerSweepModule, innerSweepDiagnostics } from './inner-sweep';
import { InnerTraceModule, innerTraceDiagnostics } from './inner-trace';
import { InnerVerifyModule, innerVerifyDiagnostics } from './inner-verify';
import { LightDigestModule, lightDigestDiagnostics } from './light-digest';
import { LightDossierModule, lightDossierDiagnostics } from './light-dossier';
import { LightLedgerModule, lightLedgerDiagnostics } from './light-ledger';
import { LightLensModule, lightLensDiagnostics } from './light-lens';
import { LightMapModule, lightMapDiagnostics } from './light-map';
import { LightPassModule, lightPassDiagnostics } from './light-pass';
import { LightProbeModule, lightProbeDiagnostics } from './light-probe';
import { LightReconModule, lightReconDiagnostics } from './light-recon';
import { LightRefreshModule, lightRefreshDiagnostics } from './light-refresh';
import { LightSweepModule, lightSweepDiagnostics } from './light-sweep';
import { LightTraceModule, lightTraceDiagnostics } from './light-trace';
import { LightVerifyModule, lightVerifyDiagnostics } from './light-verify';
import { MonthlyDigestModule, monthlyDigestDiagnostics } from './monthly-digest';
import { MonthlyDossierModule, monthlyDossierDiagnostics } from './monthly-dossier';
import { MonthlyLedgerModule, monthlyLedgerDiagnostics } from './monthly-ledger';
import { MonthlyLensModule, monthlyLensDiagnostics } from './monthly-lens';
import { MonthlyMapModule, monthlyMapDiagnostics } from './monthly-map';
import { MonthlyPassModule, monthlyPassDiagnostics } from './monthly-pass';
import { MonthlyProbeModule, monthlyProbeDiagnostics } from './monthly-probe';
import { MonthlyReconModule, monthlyReconDiagnostics } from './monthly-recon';
import { MonthlyRefreshModule, monthlyRefreshDiagnostics } from './monthly-refresh';
import { MonthlySweepModule, monthlySweepDiagnostics } from './monthly-sweep';
import { MonthlyTraceModule, monthlyTraceDiagnostics } from './monthly-trace';
import { MonthlyVerifyModule, monthlyVerifyDiagnostics } from './monthly-verify';
import { MorningDigestModule, morningDigestDiagnostics } from './morning-digest';
import { MorningDossierModule, morningDossierDiagnostics } from './morning-dossier';
import { MorningLedgerModule, morningLedgerDiagnostics } from './morning-ledger';
import { MorningLensModule, morningLensDiagnostics } from './morning-lens';
import { MorningMapModule, morningMapDiagnostics } from './morning-map';
import { MorningPassModule, morningPassDiagnostics } from './morning-pass';
import { MorningProbeModule, morningProbeDiagnostics } from './morning-probe';
import { MorningReconModule, morningReconDiagnostics } from './morning-recon';
import { MorningRefreshModule, morningRefreshDiagnostics } from './morning-refresh';
import { MorningSweepModule, morningSweepDiagnostics } from './morning-sweep';
import { MorningTraceModule, morningTraceDiagnostics } from './morning-trace';
import { MorningVerifyModule, morningVerifyDiagnostics } from './morning-verify';
import { NarrowDigestModule, narrowDigestDiagnostics } from './narrow-digest';
import { NarrowDossierModule, narrowDossierDiagnostics } from './narrow-dossier';
import { NarrowLedgerModule, narrowLedgerDiagnostics } from './narrow-ledger';
import { NarrowLensModule, narrowLensDiagnostics } from './narrow-lens';
import { NarrowMapModule, narrowMapDiagnostics } from './narrow-map';
import { NarrowPassModule, narrowPassDiagnostics } from './narrow-pass';
import { NarrowProbeModule, narrowProbeDiagnostics } from './narrow-probe';
import { NarrowReconModule, narrowReconDiagnostics } from './narrow-recon';
import { NarrowRefreshModule, narrowRefreshDiagnostics } from './narrow-refresh';
import { NarrowSweepModule, narrowSweepDiagnostics } from './narrow-sweep';
import { NarrowTraceModule, narrowTraceDiagnostics } from './narrow-trace';
import { NarrowVerifyModule, narrowVerifyDiagnostics } from './narrow-verify';
import { NightDigestModule, nightDigestDiagnostics } from './night-digest';
import { NightDossierModule, nightDossierDiagnostics } from './night-dossier';
import { NightLedgerModule, nightLedgerDiagnostics } from './night-ledger';
import { NightLensModule, nightLensDiagnostics } from './night-lens';
import { NightMapModule, nightMapDiagnostics } from './night-map';
import { NightPassModule, nightPassDiagnostics } from './night-pass';
import { NightProbeModule, nightProbeDiagnostics } from './night-probe';
import { NightReconModule, nightReconDiagnostics } from './night-recon';
import { NightRefreshModule, nightRefreshDiagnostics } from './night-refresh';
import { NightSweepModule, nightSweepDiagnostics } from './night-sweep';
import { NightTraceModule, nightTraceDiagnostics } from './night-trace';
import { NightVerifyModule, nightVerifyDiagnostics } from './night-verify';
import { OuterDigestModule, outerDigestDiagnostics } from './outer-digest';
import { OuterDossierModule, outerDossierDiagnostics } from './outer-dossier';
import { OuterLedgerModule, outerLedgerDiagnostics } from './outer-ledger';
import { OuterLensModule, outerLensDiagnostics } from './outer-lens';
import { OuterMapModule, outerMapDiagnostics } from './outer-map';
import { OuterPassModule, outerPassDiagnostics } from './outer-pass';
import { OuterProbeModule, outerProbeDiagnostics } from './outer-probe';
import { OuterReconModule, outerReconDiagnostics } from './outer-recon';
import { OuterRefreshModule, outerRefreshDiagnostics } from './outer-refresh';
import { OuterSweepModule, outerSweepDiagnostics } from './outer-sweep';
import { OuterTraceModule, outerTraceDiagnostics } from './outer-trace';
import { OuterVerifyModule, outerVerifyDiagnostics } from './outer-verify';
import { QuarterlyDigestModule, quarterlyDigestDiagnostics } from './quarterly-digest';
import { QuarterlyDossierModule, quarterlyDossierDiagnostics } from './quarterly-dossier';
import { QuarterlyLedgerModule, quarterlyLedgerDiagnostics } from './quarterly-ledger';
import { QuarterlyLensModule, quarterlyLensDiagnostics } from './quarterly-lens';
import { QuarterlyMapModule, quarterlyMapDiagnostics } from './quarterly-map';
import { QuarterlyPassModule, quarterlyPassDiagnostics } from './quarterly-pass';
import { QuarterlyProbeModule, quarterlyProbeDiagnostics } from './quarterly-probe';
import { QuarterlyReconModule, quarterlyReconDiagnostics } from './quarterly-recon';
import { QuarterlyRefreshModule, quarterlyRefreshDiagnostics } from './quarterly-refresh';
import { QuarterlySweepModule, quarterlySweepDiagnostics } from './quarterly-sweep';
import { QuarterlyTraceModule, quarterlyTraceDiagnostics } from './quarterly-trace';
import { QuarterlyVerifyModule, quarterlyVerifyDiagnostics } from './quarterly-verify';
import { QuickDigestModule, quickDigestDiagnostics } from './quick-digest';
import { QuickDossierModule, quickDossierDiagnostics } from './quick-dossier';
import { QuickLedgerModule, quickLedgerDiagnostics } from './quick-ledger';
import { QuickLensModule, quickLensDiagnostics } from './quick-lens';
import { QuickMapModule, quickMapDiagnostics } from './quick-map';
import { QuickPassModule, quickPassDiagnostics } from './quick-pass';
import { QuickProbeModule, quickProbeDiagnostics } from './quick-probe';
import { QuickReconModule, quickReconDiagnostics } from './quick-recon';
import { QuickRefreshModule, quickRefreshDiagnostics } from './quick-refresh';
import { QuickSweepModule, quickSweepDiagnostics } from './quick-sweep';
import { QuickTraceModule, quickTraceDiagnostics } from './quick-trace';
import { QuickVerifyModule, quickVerifyDiagnostics } from './quick-verify';
import { RapidDigestModule, rapidDigestDiagnostics } from './rapid-digest';
import { RapidDossierModule, rapidDossierDiagnostics } from './rapid-dossier';
import { RapidLedgerModule, rapidLedgerDiagnostics } from './rapid-ledger';
import { RapidLensModule, rapidLensDiagnostics } from './rapid-lens';
import { RapidMapModule, rapidMapDiagnostics } from './rapid-map';
import { RapidPassModule, rapidPassDiagnostics } from './rapid-pass';
import { RapidProbeModule, rapidProbeDiagnostics } from './rapid-probe';
import { RapidReconModule, rapidReconDiagnostics } from './rapid-recon';
import { RapidRefreshModule, rapidRefreshDiagnostics } from './rapid-refresh';
import { RapidSweepModule, rapidSweepDiagnostics } from './rapid-sweep';
import { RapidTraceModule, rapidTraceDiagnostics } from './rapid-trace';
import { RapidVerifyModule, rapidVerifyDiagnostics } from './rapid-verify';
import { SlowDigestModule, slowDigestDiagnostics } from './slow-digest';
import { SlowDossierModule, slowDossierDiagnostics } from './slow-dossier';
import { SlowLedgerModule, slowLedgerDiagnostics } from './slow-ledger';
import { SlowLensModule, slowLensDiagnostics } from './slow-lens';
import { SlowMapModule, slowMapDiagnostics } from './slow-map';
import { SlowPassModule, slowPassDiagnostics } from './slow-pass';
import { SlowProbeModule, slowProbeDiagnostics } from './slow-probe';
import { SlowReconModule, slowReconDiagnostics } from './slow-recon';
import { SlowRefreshModule, slowRefreshDiagnostics } from './slow-refresh';
import { SlowSweepModule, slowSweepDiagnostics } from './slow-sweep';
import { SlowTraceModule, slowTraceDiagnostics } from './slow-trace';
import { SlowVerifyModule, slowVerifyDiagnostics } from './slow-verify';
import { StrictDigestModule, strictDigestDiagnostics } from './strict-digest';
import { StrictDossierModule, strictDossierDiagnostics } from './strict-dossier';
import { StrictLedgerModule, strictLedgerDiagnostics } from './strict-ledger';
import { StrictLensModule, strictLensDiagnostics } from './strict-lens';
import { StrictMapModule, strictMapDiagnostics } from './strict-map';
import { StrictPassModule, strictPassDiagnostics } from './strict-pass';
import { StrictProbeModule, strictProbeDiagnostics } from './strict-probe';
import { StrictReconModule, strictReconDiagnostics } from './strict-recon';
import { StrictRefreshModule, strictRefreshDiagnostics } from './strict-refresh';
import { StrictSweepModule, strictSweepDiagnostics } from './strict-sweep';
import { StrictTraceModule, strictTraceDiagnostics } from './strict-trace';
import { StrictVerifyModule, strictVerifyDiagnostics } from './strict-verify';
import { WeeklyDigestModule, weeklyDigestDiagnostics } from './weekly-digest';
import { WeeklyDossierModule, weeklyDossierDiagnostics } from './weekly-dossier';
import { WeeklyLedgerModule, weeklyLedgerDiagnostics } from './weekly-ledger';
import { WeeklyLensModule, weeklyLensDiagnostics } from './weekly-lens';
import { WeeklyMapModule, weeklyMapDiagnostics } from './weekly-map';
import { WeeklyPassModule, weeklyPassDiagnostics } from './weekly-pass';
import { WeeklyProbeModule, weeklyProbeDiagnostics } from './weekly-probe';
import { WeeklyReconModule, weeklyReconDiagnostics } from './weekly-recon';
import { WeeklyRefreshModule, weeklyRefreshDiagnostics } from './weekly-refresh';
import { WeeklySweepModule, weeklySweepDiagnostics } from './weekly-sweep';
import { WeeklyTraceModule, weeklyTraceDiagnostics } from './weekly-trace';
import { WeeklyVerifyModule, weeklyVerifyDiagnostics } from './weekly-verify';
import { WideDigestModule, wideDigestDiagnostics } from './wide-digest';
import { WideDossierModule, wideDossierDiagnostics } from './wide-dossier';
import { WideLedgerModule, wideLedgerDiagnostics } from './wide-ledger';
import { WideLensModule, wideLensDiagnostics } from './wide-lens';
import { WideMapModule, wideMapDiagnostics } from './wide-map';
import { WidePassModule, widePassDiagnostics } from './wide-pass';
import { WideProbeModule, wideProbeDiagnostics } from './wide-probe';
import { WideReconModule, wideReconDiagnostics } from './wide-recon';
import { WideRefreshModule, wideRefreshDiagnostics } from './wide-refresh';
import { WideSweepModule, wideSweepDiagnostics } from './wide-sweep';
import { WideTraceModule, wideTraceDiagnostics } from './wide-trace';
import { WideVerifyModule, wideVerifyDiagnostics } from './wide-verify';

/** Minimal shape every expanded module class satisfies. */
export interface ExpandedModuleClass {
  new (): { readonly id: string };
}

/** Every expanded module class, in registration order. */
export const SCOUT_EXPANDED_MODULES: readonly ExpandedModuleClass[] = [
  CoreDigestModule,
  CoreDossierModule,
  CoreLedgerModule,
  CoreLensModule,
  CoreMapModule,
  CorePassModule,
  CoreProbeModule,
  CoreReconModule,
  CoreRefreshModule,
  CoreSweepModule,
  CoreTraceModule,
  CoreVerifyModule,
  DailyDigestModule,
  DailyDossierModule,
  DailyLedgerModule,
  DailyLensModule,
  DailyMapModule,
  DailyPassModule,
  DailyProbeModule,
  DailyReconModule,
  DailyRefreshModule,
  DailySweepModule,
  DailyTraceModule,
  DailyVerifyModule,
  DeepDigestModule,
  DeepDossierModule,
  DeepLedgerModule,
  DeepLensModule,
  DeepMapModule,
  DeepPassModule,
  DeepProbeModule,
  DeepReconModule,
  DeepRefreshModule,
  DeepSweepModule,
  DeepTraceModule,
  DeepVerifyModule,
  EdgeDigestModule,
  EdgeDossierModule,
  EdgeLedgerModule,
  EdgeLensModule,
  EdgeMapModule,
  EdgePassModule,
  EdgeProbeModule,
  EdgeReconModule,
  EdgeRefreshModule,
  EdgeSweepModule,
  EdgeTraceModule,
  EdgeVerifyModule,
  EveningDigestModule,
  EveningDossierModule,
  EveningLedgerModule,
  EveningLensModule,
  EveningMapModule,
  EveningPassModule,
  EveningProbeModule,
  EveningReconModule,
  EveningRefreshModule,
  EveningSweepModule,
  EveningTraceModule,
  EveningVerifyModule,
  GentleDigestModule,
  GentleDossierModule,
  GentleLedgerModule,
  GentleLensModule,
  GentleMapModule,
  GentlePassModule,
  GentleProbeModule,
  GentleReconModule,
  GentleRefreshModule,
  GentleSweepModule,
  GentleTraceModule,
  GentleVerifyModule,
  InnerDigestModule,
  InnerDossierModule,
  InnerLedgerModule,
  InnerLensModule,
  InnerMapModule,
  InnerPassModule,
  InnerProbeModule,
  InnerReconModule,
  InnerRefreshModule,
  InnerSweepModule,
  InnerTraceModule,
  InnerVerifyModule,
  LightDigestModule,
  LightDossierModule,
  LightLedgerModule,
  LightLensModule,
  LightMapModule,
  LightPassModule,
  LightProbeModule,
  LightReconModule,
  LightRefreshModule,
  LightSweepModule,
  LightTraceModule,
  LightVerifyModule,
  MonthlyDigestModule,
  MonthlyDossierModule,
  MonthlyLedgerModule,
  MonthlyLensModule,
  MonthlyMapModule,
  MonthlyPassModule,
  MonthlyProbeModule,
  MonthlyReconModule,
  MonthlyRefreshModule,
  MonthlySweepModule,
  MonthlyTraceModule,
  MonthlyVerifyModule,
  MorningDigestModule,
  MorningDossierModule,
  MorningLedgerModule,
  MorningLensModule,
  MorningMapModule,
  MorningPassModule,
  MorningProbeModule,
  MorningReconModule,
  MorningRefreshModule,
  MorningSweepModule,
  MorningTraceModule,
  MorningVerifyModule,
  NarrowDigestModule,
  NarrowDossierModule,
  NarrowLedgerModule,
  NarrowLensModule,
  NarrowMapModule,
  NarrowPassModule,
  NarrowProbeModule,
  NarrowReconModule,
  NarrowRefreshModule,
  NarrowSweepModule,
  NarrowTraceModule,
  NarrowVerifyModule,
  NightDigestModule,
  NightDossierModule,
  NightLedgerModule,
  NightLensModule,
  NightMapModule,
  NightPassModule,
  NightProbeModule,
  NightReconModule,
  NightRefreshModule,
  NightSweepModule,
  NightTraceModule,
  NightVerifyModule,
  OuterDigestModule,
  OuterDossierModule,
  OuterLedgerModule,
  OuterLensModule,
  OuterMapModule,
  OuterPassModule,
  OuterProbeModule,
  OuterReconModule,
  OuterRefreshModule,
  OuterSweepModule,
  OuterTraceModule,
  OuterVerifyModule,
  QuarterlyDigestModule,
  QuarterlyDossierModule,
  QuarterlyLedgerModule,
  QuarterlyLensModule,
  QuarterlyMapModule,
  QuarterlyPassModule,
  QuarterlyProbeModule,
  QuarterlyReconModule,
  QuarterlyRefreshModule,
  QuarterlySweepModule,
  QuarterlyTraceModule,
  QuarterlyVerifyModule,
  QuickDigestModule,
  QuickDossierModule,
  QuickLedgerModule,
  QuickLensModule,
  QuickMapModule,
  QuickPassModule,
  QuickProbeModule,
  QuickReconModule,
  QuickRefreshModule,
  QuickSweepModule,
  QuickTraceModule,
  QuickVerifyModule,
  RapidDigestModule,
  RapidDossierModule,
  RapidLedgerModule,
  RapidLensModule,
  RapidMapModule,
  RapidPassModule,
  RapidProbeModule,
  RapidReconModule,
  RapidRefreshModule,
  RapidSweepModule,
  RapidTraceModule,
  RapidVerifyModule,
  SlowDigestModule,
  SlowDossierModule,
  SlowLedgerModule,
  SlowLensModule,
  SlowMapModule,
  SlowPassModule,
  SlowProbeModule,
  SlowReconModule,
  SlowRefreshModule,
  SlowSweepModule,
  SlowTraceModule,
  SlowVerifyModule,
  StrictDigestModule,
  StrictDossierModule,
  StrictLedgerModule,
  StrictLensModule,
  StrictMapModule,
  StrictPassModule,
  StrictProbeModule,
  StrictReconModule,
  StrictRefreshModule,
  StrictSweepModule,
  StrictTraceModule,
  StrictVerifyModule,
  WeeklyDigestModule,
  WeeklyDossierModule,
  WeeklyLedgerModule,
  WeeklyLensModule,
  WeeklyMapModule,
  WeeklyPassModule,
  WeeklyProbeModule,
  WeeklyReconModule,
  WeeklyRefreshModule,
  WeeklySweepModule,
  WeeklyTraceModule,
  WeeklyVerifyModule,
  WideDigestModule,
  WideDossierModule,
  WideLedgerModule,
  WideLensModule,
  WideMapModule,
  WidePassModule,
  WideProbeModule,
  WideReconModule,
  WideRefreshModule,
  WideSweepModule,
  WideTraceModule,
  WideVerifyModule,
];

/** Instantiate every expanded module. */
export function expandedInstances(): readonly { readonly id: string }[] {
  return SCOUT_EXPANDED_MODULES.map((cls) => new cls());
}

/** Find one module class by id. */
export function findExpandedModule(id: string) {
  const found = expandedInstances().find((instance) => instance.id === id);
  return found ?? null;
}

/** Diagnostics for every module. */
export function scoutExpandedDiagnostics() {
  return [
    coreDigestDiagnostics(),
    coreDossierDiagnostics(),
    coreLedgerDiagnostics(),
    coreLensDiagnostics(),
    coreMapDiagnostics(),
    corePassDiagnostics(),
    coreProbeDiagnostics(),
    coreReconDiagnostics(),
    coreRefreshDiagnostics(),
    coreSweepDiagnostics(),
    coreTraceDiagnostics(),
    coreVerifyDiagnostics(),
    dailyDigestDiagnostics(),
    dailyDossierDiagnostics(),
    dailyLedgerDiagnostics(),
    dailyLensDiagnostics(),
    dailyMapDiagnostics(),
    dailyPassDiagnostics(),
    dailyProbeDiagnostics(),
    dailyReconDiagnostics(),
    dailyRefreshDiagnostics(),
    dailySweepDiagnostics(),
    dailyTraceDiagnostics(),
    dailyVerifyDiagnostics(),
    deepDigestDiagnostics(),
    deepDossierDiagnostics(),
    deepLedgerDiagnostics(),
    deepLensDiagnostics(),
    deepMapDiagnostics(),
    deepPassDiagnostics(),
    deepProbeDiagnostics(),
    deepReconDiagnostics(),
    deepRefreshDiagnostics(),
    deepSweepDiagnostics(),
    deepTraceDiagnostics(),
    deepVerifyDiagnostics(),
    edgeDigestDiagnostics(),
    edgeDossierDiagnostics(),
    edgeLedgerDiagnostics(),
    edgeLensDiagnostics(),
    edgeMapDiagnostics(),
    edgePassDiagnostics(),
    edgeProbeDiagnostics(),
    edgeReconDiagnostics(),
    edgeRefreshDiagnostics(),
    edgeSweepDiagnostics(),
    edgeTraceDiagnostics(),
    edgeVerifyDiagnostics(),
    eveningDigestDiagnostics(),
    eveningDossierDiagnostics(),
    eveningLedgerDiagnostics(),
    eveningLensDiagnostics(),
    eveningMapDiagnostics(),
    eveningPassDiagnostics(),
    eveningProbeDiagnostics(),
    eveningReconDiagnostics(),
    eveningRefreshDiagnostics(),
    eveningSweepDiagnostics(),
    eveningTraceDiagnostics(),
    eveningVerifyDiagnostics(),
    gentleDigestDiagnostics(),
    gentleDossierDiagnostics(),
    gentleLedgerDiagnostics(),
    gentleLensDiagnostics(),
    gentleMapDiagnostics(),
    gentlePassDiagnostics(),
    gentleProbeDiagnostics(),
    gentleReconDiagnostics(),
    gentleRefreshDiagnostics(),
    gentleSweepDiagnostics(),
    gentleTraceDiagnostics(),
    gentleVerifyDiagnostics(),
    innerDigestDiagnostics(),
    innerDossierDiagnostics(),
    innerLedgerDiagnostics(),
    innerLensDiagnostics(),
    innerMapDiagnostics(),
    innerPassDiagnostics(),
    innerProbeDiagnostics(),
    innerReconDiagnostics(),
    innerRefreshDiagnostics(),
    innerSweepDiagnostics(),
    innerTraceDiagnostics(),
    innerVerifyDiagnostics(),
    lightDigestDiagnostics(),
    lightDossierDiagnostics(),
    lightLedgerDiagnostics(),
    lightLensDiagnostics(),
    lightMapDiagnostics(),
    lightPassDiagnostics(),
    lightProbeDiagnostics(),
    lightReconDiagnostics(),
    lightRefreshDiagnostics(),
    lightSweepDiagnostics(),
    lightTraceDiagnostics(),
    lightVerifyDiagnostics(),
    monthlyDigestDiagnostics(),
    monthlyDossierDiagnostics(),
    monthlyLedgerDiagnostics(),
    monthlyLensDiagnostics(),
    monthlyMapDiagnostics(),
    monthlyPassDiagnostics(),
    monthlyProbeDiagnostics(),
    monthlyReconDiagnostics(),
    monthlyRefreshDiagnostics(),
    monthlySweepDiagnostics(),
    monthlyTraceDiagnostics(),
    monthlyVerifyDiagnostics(),
    morningDigestDiagnostics(),
    morningDossierDiagnostics(),
    morningLedgerDiagnostics(),
    morningLensDiagnostics(),
    morningMapDiagnostics(),
    morningPassDiagnostics(),
    morningProbeDiagnostics(),
    morningReconDiagnostics(),
    morningRefreshDiagnostics(),
    morningSweepDiagnostics(),
    morningTraceDiagnostics(),
    morningVerifyDiagnostics(),
    narrowDigestDiagnostics(),
    narrowDossierDiagnostics(),
    narrowLedgerDiagnostics(),
    narrowLensDiagnostics(),
    narrowMapDiagnostics(),
    narrowPassDiagnostics(),
    narrowProbeDiagnostics(),
    narrowReconDiagnostics(),
    narrowRefreshDiagnostics(),
    narrowSweepDiagnostics(),
    narrowTraceDiagnostics(),
    narrowVerifyDiagnostics(),
    nightDigestDiagnostics(),
    nightDossierDiagnostics(),
    nightLedgerDiagnostics(),
    nightLensDiagnostics(),
    nightMapDiagnostics(),
    nightPassDiagnostics(),
    nightProbeDiagnostics(),
    nightReconDiagnostics(),
    nightRefreshDiagnostics(),
    nightSweepDiagnostics(),
    nightTraceDiagnostics(),
    nightVerifyDiagnostics(),
    outerDigestDiagnostics(),
    outerDossierDiagnostics(),
    outerLedgerDiagnostics(),
    outerLensDiagnostics(),
    outerMapDiagnostics(),
    outerPassDiagnostics(),
    outerProbeDiagnostics(),
    outerReconDiagnostics(),
    outerRefreshDiagnostics(),
    outerSweepDiagnostics(),
    outerTraceDiagnostics(),
    outerVerifyDiagnostics(),
    quarterlyDigestDiagnostics(),
    quarterlyDossierDiagnostics(),
    quarterlyLedgerDiagnostics(),
    quarterlyLensDiagnostics(),
    quarterlyMapDiagnostics(),
    quarterlyPassDiagnostics(),
    quarterlyProbeDiagnostics(),
    quarterlyReconDiagnostics(),
    quarterlyRefreshDiagnostics(),
    quarterlySweepDiagnostics(),
    quarterlyTraceDiagnostics(),
    quarterlyVerifyDiagnostics(),
    quickDigestDiagnostics(),
    quickDossierDiagnostics(),
    quickLedgerDiagnostics(),
    quickLensDiagnostics(),
    quickMapDiagnostics(),
    quickPassDiagnostics(),
    quickProbeDiagnostics(),
    quickReconDiagnostics(),
    quickRefreshDiagnostics(),
    quickSweepDiagnostics(),
    quickTraceDiagnostics(),
    quickVerifyDiagnostics(),
    rapidDigestDiagnostics(),
    rapidDossierDiagnostics(),
    rapidLedgerDiagnostics(),
    rapidLensDiagnostics(),
    rapidMapDiagnostics(),
    rapidPassDiagnostics(),
    rapidProbeDiagnostics(),
    rapidReconDiagnostics(),
    rapidRefreshDiagnostics(),
    rapidSweepDiagnostics(),
    rapidTraceDiagnostics(),
    rapidVerifyDiagnostics(),
    slowDigestDiagnostics(),
    slowDossierDiagnostics(),
    slowLedgerDiagnostics(),
    slowLensDiagnostics(),
    slowMapDiagnostics(),
    slowPassDiagnostics(),
    slowProbeDiagnostics(),
    slowReconDiagnostics(),
    slowRefreshDiagnostics(),
    slowSweepDiagnostics(),
    slowTraceDiagnostics(),
    slowVerifyDiagnostics(),
    strictDigestDiagnostics(),
    strictDossierDiagnostics(),
    strictLedgerDiagnostics(),
    strictLensDiagnostics(),
    strictMapDiagnostics(),
    strictPassDiagnostics(),
    strictProbeDiagnostics(),
    strictReconDiagnostics(),
    strictRefreshDiagnostics(),
    strictSweepDiagnostics(),
    strictTraceDiagnostics(),
    strictVerifyDiagnostics(),
    weeklyDigestDiagnostics(),
    weeklyDossierDiagnostics(),
    weeklyLedgerDiagnostics(),
    weeklyLensDiagnostics(),
    weeklyMapDiagnostics(),
    weeklyPassDiagnostics(),
    weeklyProbeDiagnostics(),
    weeklyReconDiagnostics(),
    weeklyRefreshDiagnostics(),
    weeklySweepDiagnostics(),
    weeklyTraceDiagnostics(),
    weeklyVerifyDiagnostics(),
    wideDigestDiagnostics(),
    wideDossierDiagnostics(),
    wideLedgerDiagnostics(),
    wideLensDiagnostics(),
    wideMapDiagnostics(),
    widePassDiagnostics(),
    wideProbeDiagnostics(),
    wideReconDiagnostics(),
    wideRefreshDiagnostics(),
    wideSweepDiagnostics(),
    wideTraceDiagnostics(),
    wideVerifyDiagnostics(),
  ];
}

export const SCOUT_EXPANDED_COUNT = 240;
