import { CoreAtlasModule, coreAtlasDiagnostics } from './core-atlas';
import { CoreBeaconModule, coreBeaconDiagnostics } from './core-beacon';
import { CoreCadenceModule, coreCadenceDiagnostics } from './core-cadence';
import { CoreContourModule, coreContourDiagnostics } from './core-contour';
import { CoreEchoModule, coreEchoDiagnostics } from './core-echo';
import { CoreFieldModule, coreFieldDiagnostics } from './core-field';
import { CoreGaugeModule, coreGaugeDiagnostics } from './core-gauge';
import { CoreLedgerModule, coreLedgerDiagnostics } from './core-ledger';
import { CoreMirrorModule, coreMirrorDiagnostics } from './core-mirror';
import { CorePrismModule, corePrismDiagnostics } from './core-prism';
import { CorePulseModule, corePulseDiagnostics } from './core-pulse';
import { CoreTallyModule, coreTallyDiagnostics } from './core-tally';
import { DailyAtlasModule, dailyAtlasDiagnostics } from './daily-atlas';
import { DailyBeaconModule, dailyBeaconDiagnostics } from './daily-beacon';
import { DailyCadenceModule, dailyCadenceDiagnostics } from './daily-cadence';
import { DailyContourModule, dailyContourDiagnostics } from './daily-contour';
import { DailyEchoModule, dailyEchoDiagnostics } from './daily-echo';
import { DailyFieldModule, dailyFieldDiagnostics } from './daily-field';
import { DailyGaugeModule, dailyGaugeDiagnostics } from './daily-gauge';
import { DailyLedgerModule, dailyLedgerDiagnostics } from './daily-ledger';
import { DailyMirrorModule, dailyMirrorDiagnostics } from './daily-mirror';
import { DailyPrismModule, dailyPrismDiagnostics } from './daily-prism';
import { DailyPulseModule, dailyPulseDiagnostics } from './daily-pulse';
import { DailyTallyModule, dailyTallyDiagnostics } from './daily-tally';
import { DeepAtlasModule, deepAtlasDiagnostics } from './deep-atlas';
import { DeepBeaconModule, deepBeaconDiagnostics } from './deep-beacon';
import { DeepCadenceModule, deepCadenceDiagnostics } from './deep-cadence';
import { DeepContourModule, deepContourDiagnostics } from './deep-contour';
import { DeepEchoModule, deepEchoDiagnostics } from './deep-echo';
import { DeepFieldModule, deepFieldDiagnostics } from './deep-field';
import { DeepGaugeModule, deepGaugeDiagnostics } from './deep-gauge';
import { DeepLedgerModule, deepLedgerDiagnostics } from './deep-ledger';
import { DeepMirrorModule, deepMirrorDiagnostics } from './deep-mirror';
import { DeepPrismModule, deepPrismDiagnostics } from './deep-prism';
import { DeepPulseModule, deepPulseDiagnostics } from './deep-pulse';
import { DeepTallyModule, deepTallyDiagnostics } from './deep-tally';
import { EdgeAtlasModule, edgeAtlasDiagnostics } from './edge-atlas';
import { EdgeBeaconModule, edgeBeaconDiagnostics } from './edge-beacon';
import { EdgeCadenceModule, edgeCadenceDiagnostics } from './edge-cadence';
import { EdgeContourModule, edgeContourDiagnostics } from './edge-contour';
import { EdgeEchoModule, edgeEchoDiagnostics } from './edge-echo';
import { EdgeFieldModule, edgeFieldDiagnostics } from './edge-field';
import { EdgeGaugeModule, edgeGaugeDiagnostics } from './edge-gauge';
import { EdgeLedgerModule, edgeLedgerDiagnostics } from './edge-ledger';
import { EdgeMirrorModule, edgeMirrorDiagnostics } from './edge-mirror';
import { EdgePrismModule, edgePrismDiagnostics } from './edge-prism';
import { EdgePulseModule, edgePulseDiagnostics } from './edge-pulse';
import { EdgeTallyModule, edgeTallyDiagnostics } from './edge-tally';
import { EveningAtlasModule, eveningAtlasDiagnostics } from './evening-atlas';
import { EveningBeaconModule, eveningBeaconDiagnostics } from './evening-beacon';
import { EveningCadenceModule, eveningCadenceDiagnostics } from './evening-cadence';
import { EveningContourModule, eveningContourDiagnostics } from './evening-contour';
import { EveningEchoModule, eveningEchoDiagnostics } from './evening-echo';
import { EveningFieldModule, eveningFieldDiagnostics } from './evening-field';
import { EveningGaugeModule, eveningGaugeDiagnostics } from './evening-gauge';
import { EveningLedgerModule, eveningLedgerDiagnostics } from './evening-ledger';
import { EveningMirrorModule, eveningMirrorDiagnostics } from './evening-mirror';
import { EveningPrismModule, eveningPrismDiagnostics } from './evening-prism';
import { EveningPulseModule, eveningPulseDiagnostics } from './evening-pulse';
import { EveningTallyModule, eveningTallyDiagnostics } from './evening-tally';
import { GentleAtlasModule, gentleAtlasDiagnostics } from './gentle-atlas';
import { GentleBeaconModule, gentleBeaconDiagnostics } from './gentle-beacon';
import { GentleCadenceModule, gentleCadenceDiagnostics } from './gentle-cadence';
import { GentleContourModule, gentleContourDiagnostics } from './gentle-contour';
import { GentleEchoModule, gentleEchoDiagnostics } from './gentle-echo';
import { GentleFieldModule, gentleFieldDiagnostics } from './gentle-field';
import { GentleGaugeModule, gentleGaugeDiagnostics } from './gentle-gauge';
import { GentleLedgerModule, gentleLedgerDiagnostics } from './gentle-ledger';
import { GentleMirrorModule, gentleMirrorDiagnostics } from './gentle-mirror';
import { GentlePrismModule, gentlePrismDiagnostics } from './gentle-prism';
import { GentlePulseModule, gentlePulseDiagnostics } from './gentle-pulse';
import { GentleTallyModule, gentleTallyDiagnostics } from './gentle-tally';
import { InnerAtlasModule, innerAtlasDiagnostics } from './inner-atlas';
import { InnerBeaconModule, innerBeaconDiagnostics } from './inner-beacon';
import { InnerCadenceModule, innerCadenceDiagnostics } from './inner-cadence';
import { InnerContourModule, innerContourDiagnostics } from './inner-contour';
import { InnerEchoModule, innerEchoDiagnostics } from './inner-echo';
import { InnerFieldModule, innerFieldDiagnostics } from './inner-field';
import { InnerGaugeModule, innerGaugeDiagnostics } from './inner-gauge';
import { InnerLedgerModule, innerLedgerDiagnostics } from './inner-ledger';
import { InnerMirrorModule, innerMirrorDiagnostics } from './inner-mirror';
import { InnerPrismModule, innerPrismDiagnostics } from './inner-prism';
import { InnerPulseModule, innerPulseDiagnostics } from './inner-pulse';
import { InnerTallyModule, innerTallyDiagnostics } from './inner-tally';
import { LightAtlasModule, lightAtlasDiagnostics } from './light-atlas';
import { LightBeaconModule, lightBeaconDiagnostics } from './light-beacon';
import { LightCadenceModule, lightCadenceDiagnostics } from './light-cadence';
import { LightContourModule, lightContourDiagnostics } from './light-contour';
import { LightEchoModule, lightEchoDiagnostics } from './light-echo';
import { LightFieldModule, lightFieldDiagnostics } from './light-field';
import { LightGaugeModule, lightGaugeDiagnostics } from './light-gauge';
import { LightLedgerModule, lightLedgerDiagnostics } from './light-ledger';
import { LightMirrorModule, lightMirrorDiagnostics } from './light-mirror';
import { LightPrismModule, lightPrismDiagnostics } from './light-prism';
import { LightPulseModule, lightPulseDiagnostics } from './light-pulse';
import { LightTallyModule, lightTallyDiagnostics } from './light-tally';
import { MonthlyAtlasModule, monthlyAtlasDiagnostics } from './monthly-atlas';
import { MonthlyBeaconModule, monthlyBeaconDiagnostics } from './monthly-beacon';
import { MonthlyCadenceModule, monthlyCadenceDiagnostics } from './monthly-cadence';
import { MonthlyContourModule, monthlyContourDiagnostics } from './monthly-contour';
import { MonthlyEchoModule, monthlyEchoDiagnostics } from './monthly-echo';
import { MonthlyFieldModule, monthlyFieldDiagnostics } from './monthly-field';
import { MonthlyGaugeModule, monthlyGaugeDiagnostics } from './monthly-gauge';
import { MonthlyLedgerModule, monthlyLedgerDiagnostics } from './monthly-ledger';
import { MonthlyMirrorModule, monthlyMirrorDiagnostics } from './monthly-mirror';
import { MonthlyPrismModule, monthlyPrismDiagnostics } from './monthly-prism';
import { MonthlyPulseModule, monthlyPulseDiagnostics } from './monthly-pulse';
import { MonthlyTallyModule, monthlyTallyDiagnostics } from './monthly-tally';
import { MorningAtlasModule, morningAtlasDiagnostics } from './morning-atlas';
import { MorningBeaconModule, morningBeaconDiagnostics } from './morning-beacon';
import { MorningCadenceModule, morningCadenceDiagnostics } from './morning-cadence';
import { MorningContourModule, morningContourDiagnostics } from './morning-contour';
import { MorningEchoModule, morningEchoDiagnostics } from './morning-echo';
import { MorningFieldModule, morningFieldDiagnostics } from './morning-field';
import { MorningGaugeModule, morningGaugeDiagnostics } from './morning-gauge';
import { MorningLedgerModule, morningLedgerDiagnostics } from './morning-ledger';
import { MorningMirrorModule, morningMirrorDiagnostics } from './morning-mirror';
import { MorningPrismModule, morningPrismDiagnostics } from './morning-prism';
import { MorningPulseModule, morningPulseDiagnostics } from './morning-pulse';
import { MorningTallyModule, morningTallyDiagnostics } from './morning-tally';
import { NarrowAtlasModule, narrowAtlasDiagnostics } from './narrow-atlas';
import { NarrowBeaconModule, narrowBeaconDiagnostics } from './narrow-beacon';
import { NarrowCadenceModule, narrowCadenceDiagnostics } from './narrow-cadence';
import { NarrowContourModule, narrowContourDiagnostics } from './narrow-contour';
import { NarrowEchoModule, narrowEchoDiagnostics } from './narrow-echo';
import { NarrowFieldModule, narrowFieldDiagnostics } from './narrow-field';
import { NarrowGaugeModule, narrowGaugeDiagnostics } from './narrow-gauge';
import { NarrowLedgerModule, narrowLedgerDiagnostics } from './narrow-ledger';
import { NarrowMirrorModule, narrowMirrorDiagnostics } from './narrow-mirror';
import { NarrowPrismModule, narrowPrismDiagnostics } from './narrow-prism';
import { NarrowPulseModule, narrowPulseDiagnostics } from './narrow-pulse';
import { NarrowTallyModule, narrowTallyDiagnostics } from './narrow-tally';
import { NightAtlasModule, nightAtlasDiagnostics } from './night-atlas';
import { NightBeaconModule, nightBeaconDiagnostics } from './night-beacon';
import { NightCadenceModule, nightCadenceDiagnostics } from './night-cadence';
import { NightContourModule, nightContourDiagnostics } from './night-contour';
import { NightEchoModule, nightEchoDiagnostics } from './night-echo';
import { NightFieldModule, nightFieldDiagnostics } from './night-field';
import { NightGaugeModule, nightGaugeDiagnostics } from './night-gauge';
import { NightLedgerModule, nightLedgerDiagnostics } from './night-ledger';
import { NightMirrorModule, nightMirrorDiagnostics } from './night-mirror';
import { NightPrismModule, nightPrismDiagnostics } from './night-prism';
import { NightPulseModule, nightPulseDiagnostics } from './night-pulse';
import { NightTallyModule, nightTallyDiagnostics } from './night-tally';
import { OuterAtlasModule, outerAtlasDiagnostics } from './outer-atlas';
import { OuterBeaconModule, outerBeaconDiagnostics } from './outer-beacon';
import { OuterCadenceModule, outerCadenceDiagnostics } from './outer-cadence';
import { OuterContourModule, outerContourDiagnostics } from './outer-contour';
import { OuterEchoModule, outerEchoDiagnostics } from './outer-echo';
import { OuterFieldModule, outerFieldDiagnostics } from './outer-field';
import { OuterGaugeModule, outerGaugeDiagnostics } from './outer-gauge';
import { OuterLedgerModule, outerLedgerDiagnostics } from './outer-ledger';
import { OuterMirrorModule, outerMirrorDiagnostics } from './outer-mirror';
import { OuterPrismModule, outerPrismDiagnostics } from './outer-prism';
import { OuterPulseModule, outerPulseDiagnostics } from './outer-pulse';
import { OuterTallyModule, outerTallyDiagnostics } from './outer-tally';
import { QuarterlyAtlasModule, quarterlyAtlasDiagnostics } from './quarterly-atlas';
import { QuarterlyBeaconModule, quarterlyBeaconDiagnostics } from './quarterly-beacon';
import { QuarterlyCadenceModule, quarterlyCadenceDiagnostics } from './quarterly-cadence';
import { QuarterlyContourModule, quarterlyContourDiagnostics } from './quarterly-contour';
import { QuarterlyEchoModule, quarterlyEchoDiagnostics } from './quarterly-echo';
import { QuarterlyFieldModule, quarterlyFieldDiagnostics } from './quarterly-field';
import { QuarterlyGaugeModule, quarterlyGaugeDiagnostics } from './quarterly-gauge';
import { QuarterlyLedgerModule, quarterlyLedgerDiagnostics } from './quarterly-ledger';
import { QuarterlyMirrorModule, quarterlyMirrorDiagnostics } from './quarterly-mirror';
import { QuarterlyPrismModule, quarterlyPrismDiagnostics } from './quarterly-prism';
import { QuarterlyPulseModule, quarterlyPulseDiagnostics } from './quarterly-pulse';
import { QuarterlyTallyModule, quarterlyTallyDiagnostics } from './quarterly-tally';
import { QuickAtlasModule, quickAtlasDiagnostics } from './quick-atlas';
import { QuickBeaconModule, quickBeaconDiagnostics } from './quick-beacon';
import { QuickCadenceModule, quickCadenceDiagnostics } from './quick-cadence';
import { QuickContourModule, quickContourDiagnostics } from './quick-contour';
import { QuickEchoModule, quickEchoDiagnostics } from './quick-echo';
import { QuickFieldModule, quickFieldDiagnostics } from './quick-field';
import { QuickGaugeModule, quickGaugeDiagnostics } from './quick-gauge';
import { QuickLedgerModule, quickLedgerDiagnostics } from './quick-ledger';
import { QuickMirrorModule, quickMirrorDiagnostics } from './quick-mirror';
import { QuickPrismModule, quickPrismDiagnostics } from './quick-prism';
import { QuickPulseModule, quickPulseDiagnostics } from './quick-pulse';
import { QuickTallyModule, quickTallyDiagnostics } from './quick-tally';
import { RapidAtlasModule, rapidAtlasDiagnostics } from './rapid-atlas';
import { RapidBeaconModule, rapidBeaconDiagnostics } from './rapid-beacon';
import { RapidCadenceModule, rapidCadenceDiagnostics } from './rapid-cadence';
import { RapidContourModule, rapidContourDiagnostics } from './rapid-contour';
import { RapidEchoModule, rapidEchoDiagnostics } from './rapid-echo';
import { RapidFieldModule, rapidFieldDiagnostics } from './rapid-field';
import { RapidGaugeModule, rapidGaugeDiagnostics } from './rapid-gauge';
import { RapidLedgerModule, rapidLedgerDiagnostics } from './rapid-ledger';
import { RapidMirrorModule, rapidMirrorDiagnostics } from './rapid-mirror';
import { RapidPrismModule, rapidPrismDiagnostics } from './rapid-prism';
import { RapidPulseModule, rapidPulseDiagnostics } from './rapid-pulse';
import { RapidTallyModule, rapidTallyDiagnostics } from './rapid-tally';
import { SlowAtlasModule, slowAtlasDiagnostics } from './slow-atlas';
import { SlowBeaconModule, slowBeaconDiagnostics } from './slow-beacon';
import { SlowCadenceModule, slowCadenceDiagnostics } from './slow-cadence';
import { SlowContourModule, slowContourDiagnostics } from './slow-contour';
import { SlowEchoModule, slowEchoDiagnostics } from './slow-echo';
import { SlowFieldModule, slowFieldDiagnostics } from './slow-field';
import { SlowGaugeModule, slowGaugeDiagnostics } from './slow-gauge';
import { SlowLedgerModule, slowLedgerDiagnostics } from './slow-ledger';
import { SlowMirrorModule, slowMirrorDiagnostics } from './slow-mirror';
import { SlowPrismModule, slowPrismDiagnostics } from './slow-prism';
import { SlowPulseModule, slowPulseDiagnostics } from './slow-pulse';
import { SlowTallyModule, slowTallyDiagnostics } from './slow-tally';
import { StrictAtlasModule, strictAtlasDiagnostics } from './strict-atlas';
import { StrictBeaconModule, strictBeaconDiagnostics } from './strict-beacon';
import { StrictCadenceModule, strictCadenceDiagnostics } from './strict-cadence';
import { StrictContourModule, strictContourDiagnostics } from './strict-contour';
import { StrictEchoModule, strictEchoDiagnostics } from './strict-echo';
import { StrictFieldModule, strictFieldDiagnostics } from './strict-field';
import { StrictGaugeModule, strictGaugeDiagnostics } from './strict-gauge';
import { StrictLedgerModule, strictLedgerDiagnostics } from './strict-ledger';
import { StrictMirrorModule, strictMirrorDiagnostics } from './strict-mirror';
import { StrictPrismModule, strictPrismDiagnostics } from './strict-prism';
import { StrictPulseModule, strictPulseDiagnostics } from './strict-pulse';
import { StrictTallyModule, strictTallyDiagnostics } from './strict-tally';
import { WeeklyAtlasModule, weeklyAtlasDiagnostics } from './weekly-atlas';
import { WeeklyBeaconModule, weeklyBeaconDiagnostics } from './weekly-beacon';
import { WeeklyCadenceModule, weeklyCadenceDiagnostics } from './weekly-cadence';
import { WeeklyContourModule, weeklyContourDiagnostics } from './weekly-contour';
import { WeeklyEchoModule, weeklyEchoDiagnostics } from './weekly-echo';
import { WeeklyFieldModule, weeklyFieldDiagnostics } from './weekly-field';
import { WeeklyGaugeModule, weeklyGaugeDiagnostics } from './weekly-gauge';
import { WeeklyLedgerModule, weeklyLedgerDiagnostics } from './weekly-ledger';
import { WeeklyMirrorModule, weeklyMirrorDiagnostics } from './weekly-mirror';
import { WeeklyPrismModule, weeklyPrismDiagnostics } from './weekly-prism';
import { WeeklyPulseModule, weeklyPulseDiagnostics } from './weekly-pulse';
import { WeeklyTallyModule, weeklyTallyDiagnostics } from './weekly-tally';
import { WideAtlasModule, wideAtlasDiagnostics } from './wide-atlas';
import { WideBeaconModule, wideBeaconDiagnostics } from './wide-beacon';
import { WideCadenceModule, wideCadenceDiagnostics } from './wide-cadence';
import { WideContourModule, wideContourDiagnostics } from './wide-contour';
import { WideEchoModule, wideEchoDiagnostics } from './wide-echo';
import { WideFieldModule, wideFieldDiagnostics } from './wide-field';
import { WideGaugeModule, wideGaugeDiagnostics } from './wide-gauge';
import { WideLedgerModule, wideLedgerDiagnostics } from './wide-ledger';
import { WideMirrorModule, wideMirrorDiagnostics } from './wide-mirror';
import { WidePrismModule, widePrismDiagnostics } from './wide-prism';
import { WidePulseModule, widePulseDiagnostics } from './wide-pulse';
import { WideTallyModule, wideTallyDiagnostics } from './wide-tally';

/** Minimal shape every expanded module class satisfies. */
export interface ExpandedModuleClass {
  new (): { readonly id: string };
}

/** Every expanded module class, in registration order. */
export const INSIGHT_EXPANDED_MODULES: readonly ExpandedModuleClass[] = [
  CoreAtlasModule,
  CoreBeaconModule,
  CoreCadenceModule,
  CoreContourModule,
  CoreEchoModule,
  CoreFieldModule,
  CoreGaugeModule,
  CoreLedgerModule,
  CoreMirrorModule,
  CorePrismModule,
  CorePulseModule,
  CoreTallyModule,
  DailyAtlasModule,
  DailyBeaconModule,
  DailyCadenceModule,
  DailyContourModule,
  DailyEchoModule,
  DailyFieldModule,
  DailyGaugeModule,
  DailyLedgerModule,
  DailyMirrorModule,
  DailyPrismModule,
  DailyPulseModule,
  DailyTallyModule,
  DeepAtlasModule,
  DeepBeaconModule,
  DeepCadenceModule,
  DeepContourModule,
  DeepEchoModule,
  DeepFieldModule,
  DeepGaugeModule,
  DeepLedgerModule,
  DeepMirrorModule,
  DeepPrismModule,
  DeepPulseModule,
  DeepTallyModule,
  EdgeAtlasModule,
  EdgeBeaconModule,
  EdgeCadenceModule,
  EdgeContourModule,
  EdgeEchoModule,
  EdgeFieldModule,
  EdgeGaugeModule,
  EdgeLedgerModule,
  EdgeMirrorModule,
  EdgePrismModule,
  EdgePulseModule,
  EdgeTallyModule,
  EveningAtlasModule,
  EveningBeaconModule,
  EveningCadenceModule,
  EveningContourModule,
  EveningEchoModule,
  EveningFieldModule,
  EveningGaugeModule,
  EveningLedgerModule,
  EveningMirrorModule,
  EveningPrismModule,
  EveningPulseModule,
  EveningTallyModule,
  GentleAtlasModule,
  GentleBeaconModule,
  GentleCadenceModule,
  GentleContourModule,
  GentleEchoModule,
  GentleFieldModule,
  GentleGaugeModule,
  GentleLedgerModule,
  GentleMirrorModule,
  GentlePrismModule,
  GentlePulseModule,
  GentleTallyModule,
  InnerAtlasModule,
  InnerBeaconModule,
  InnerCadenceModule,
  InnerContourModule,
  InnerEchoModule,
  InnerFieldModule,
  InnerGaugeModule,
  InnerLedgerModule,
  InnerMirrorModule,
  InnerPrismModule,
  InnerPulseModule,
  InnerTallyModule,
  LightAtlasModule,
  LightBeaconModule,
  LightCadenceModule,
  LightContourModule,
  LightEchoModule,
  LightFieldModule,
  LightGaugeModule,
  LightLedgerModule,
  LightMirrorModule,
  LightPrismModule,
  LightPulseModule,
  LightTallyModule,
  MonthlyAtlasModule,
  MonthlyBeaconModule,
  MonthlyCadenceModule,
  MonthlyContourModule,
  MonthlyEchoModule,
  MonthlyFieldModule,
  MonthlyGaugeModule,
  MonthlyLedgerModule,
  MonthlyMirrorModule,
  MonthlyPrismModule,
  MonthlyPulseModule,
  MonthlyTallyModule,
  MorningAtlasModule,
  MorningBeaconModule,
  MorningCadenceModule,
  MorningContourModule,
  MorningEchoModule,
  MorningFieldModule,
  MorningGaugeModule,
  MorningLedgerModule,
  MorningMirrorModule,
  MorningPrismModule,
  MorningPulseModule,
  MorningTallyModule,
  NarrowAtlasModule,
  NarrowBeaconModule,
  NarrowCadenceModule,
  NarrowContourModule,
  NarrowEchoModule,
  NarrowFieldModule,
  NarrowGaugeModule,
  NarrowLedgerModule,
  NarrowMirrorModule,
  NarrowPrismModule,
  NarrowPulseModule,
  NarrowTallyModule,
  NightAtlasModule,
  NightBeaconModule,
  NightCadenceModule,
  NightContourModule,
  NightEchoModule,
  NightFieldModule,
  NightGaugeModule,
  NightLedgerModule,
  NightMirrorModule,
  NightPrismModule,
  NightPulseModule,
  NightTallyModule,
  OuterAtlasModule,
  OuterBeaconModule,
  OuterCadenceModule,
  OuterContourModule,
  OuterEchoModule,
  OuterFieldModule,
  OuterGaugeModule,
  OuterLedgerModule,
  OuterMirrorModule,
  OuterPrismModule,
  OuterPulseModule,
  OuterTallyModule,
  QuarterlyAtlasModule,
  QuarterlyBeaconModule,
  QuarterlyCadenceModule,
  QuarterlyContourModule,
  QuarterlyEchoModule,
  QuarterlyFieldModule,
  QuarterlyGaugeModule,
  QuarterlyLedgerModule,
  QuarterlyMirrorModule,
  QuarterlyPrismModule,
  QuarterlyPulseModule,
  QuarterlyTallyModule,
  QuickAtlasModule,
  QuickBeaconModule,
  QuickCadenceModule,
  QuickContourModule,
  QuickEchoModule,
  QuickFieldModule,
  QuickGaugeModule,
  QuickLedgerModule,
  QuickMirrorModule,
  QuickPrismModule,
  QuickPulseModule,
  QuickTallyModule,
  RapidAtlasModule,
  RapidBeaconModule,
  RapidCadenceModule,
  RapidContourModule,
  RapidEchoModule,
  RapidFieldModule,
  RapidGaugeModule,
  RapidLedgerModule,
  RapidMirrorModule,
  RapidPrismModule,
  RapidPulseModule,
  RapidTallyModule,
  SlowAtlasModule,
  SlowBeaconModule,
  SlowCadenceModule,
  SlowContourModule,
  SlowEchoModule,
  SlowFieldModule,
  SlowGaugeModule,
  SlowLedgerModule,
  SlowMirrorModule,
  SlowPrismModule,
  SlowPulseModule,
  SlowTallyModule,
  StrictAtlasModule,
  StrictBeaconModule,
  StrictCadenceModule,
  StrictContourModule,
  StrictEchoModule,
  StrictFieldModule,
  StrictGaugeModule,
  StrictLedgerModule,
  StrictMirrorModule,
  StrictPrismModule,
  StrictPulseModule,
  StrictTallyModule,
  WeeklyAtlasModule,
  WeeklyBeaconModule,
  WeeklyCadenceModule,
  WeeklyContourModule,
  WeeklyEchoModule,
  WeeklyFieldModule,
  WeeklyGaugeModule,
  WeeklyLedgerModule,
  WeeklyMirrorModule,
  WeeklyPrismModule,
  WeeklyPulseModule,
  WeeklyTallyModule,
  WideAtlasModule,
  WideBeaconModule,
  WideCadenceModule,
  WideContourModule,
  WideEchoModule,
  WideFieldModule,
  WideGaugeModule,
  WideLedgerModule,
  WideMirrorModule,
  WidePrismModule,
  WidePulseModule,
  WideTallyModule,
];

/** Instantiate every expanded module. */
export function expandedInstances(): readonly { readonly id: string }[] {
  return INSIGHT_EXPANDED_MODULES.map((cls) => new cls());
}

/** Find one module class by id. */
export function findExpandedModule(id: string) {
  const found = expandedInstances().find((instance) => instance.id === id);
  return found ?? null;
}

/** Diagnostics for every module. */
export function insightExpandedDiagnostics() {
  return [
    coreAtlasDiagnostics(),
    coreBeaconDiagnostics(),
    coreCadenceDiagnostics(),
    coreContourDiagnostics(),
    coreEchoDiagnostics(),
    coreFieldDiagnostics(),
    coreGaugeDiagnostics(),
    coreLedgerDiagnostics(),
    coreMirrorDiagnostics(),
    corePrismDiagnostics(),
    corePulseDiagnostics(),
    coreTallyDiagnostics(),
    dailyAtlasDiagnostics(),
    dailyBeaconDiagnostics(),
    dailyCadenceDiagnostics(),
    dailyContourDiagnostics(),
    dailyEchoDiagnostics(),
    dailyFieldDiagnostics(),
    dailyGaugeDiagnostics(),
    dailyLedgerDiagnostics(),
    dailyMirrorDiagnostics(),
    dailyPrismDiagnostics(),
    dailyPulseDiagnostics(),
    dailyTallyDiagnostics(),
    deepAtlasDiagnostics(),
    deepBeaconDiagnostics(),
    deepCadenceDiagnostics(),
    deepContourDiagnostics(),
    deepEchoDiagnostics(),
    deepFieldDiagnostics(),
    deepGaugeDiagnostics(),
    deepLedgerDiagnostics(),
    deepMirrorDiagnostics(),
    deepPrismDiagnostics(),
    deepPulseDiagnostics(),
    deepTallyDiagnostics(),
    edgeAtlasDiagnostics(),
    edgeBeaconDiagnostics(),
    edgeCadenceDiagnostics(),
    edgeContourDiagnostics(),
    edgeEchoDiagnostics(),
    edgeFieldDiagnostics(),
    edgeGaugeDiagnostics(),
    edgeLedgerDiagnostics(),
    edgeMirrorDiagnostics(),
    edgePrismDiagnostics(),
    edgePulseDiagnostics(),
    edgeTallyDiagnostics(),
    eveningAtlasDiagnostics(),
    eveningBeaconDiagnostics(),
    eveningCadenceDiagnostics(),
    eveningContourDiagnostics(),
    eveningEchoDiagnostics(),
    eveningFieldDiagnostics(),
    eveningGaugeDiagnostics(),
    eveningLedgerDiagnostics(),
    eveningMirrorDiagnostics(),
    eveningPrismDiagnostics(),
    eveningPulseDiagnostics(),
    eveningTallyDiagnostics(),
    gentleAtlasDiagnostics(),
    gentleBeaconDiagnostics(),
    gentleCadenceDiagnostics(),
    gentleContourDiagnostics(),
    gentleEchoDiagnostics(),
    gentleFieldDiagnostics(),
    gentleGaugeDiagnostics(),
    gentleLedgerDiagnostics(),
    gentleMirrorDiagnostics(),
    gentlePrismDiagnostics(),
    gentlePulseDiagnostics(),
    gentleTallyDiagnostics(),
    innerAtlasDiagnostics(),
    innerBeaconDiagnostics(),
    innerCadenceDiagnostics(),
    innerContourDiagnostics(),
    innerEchoDiagnostics(),
    innerFieldDiagnostics(),
    innerGaugeDiagnostics(),
    innerLedgerDiagnostics(),
    innerMirrorDiagnostics(),
    innerPrismDiagnostics(),
    innerPulseDiagnostics(),
    innerTallyDiagnostics(),
    lightAtlasDiagnostics(),
    lightBeaconDiagnostics(),
    lightCadenceDiagnostics(),
    lightContourDiagnostics(),
    lightEchoDiagnostics(),
    lightFieldDiagnostics(),
    lightGaugeDiagnostics(),
    lightLedgerDiagnostics(),
    lightMirrorDiagnostics(),
    lightPrismDiagnostics(),
    lightPulseDiagnostics(),
    lightTallyDiagnostics(),
    monthlyAtlasDiagnostics(),
    monthlyBeaconDiagnostics(),
    monthlyCadenceDiagnostics(),
    monthlyContourDiagnostics(),
    monthlyEchoDiagnostics(),
    monthlyFieldDiagnostics(),
    monthlyGaugeDiagnostics(),
    monthlyLedgerDiagnostics(),
    monthlyMirrorDiagnostics(),
    monthlyPrismDiagnostics(),
    monthlyPulseDiagnostics(),
    monthlyTallyDiagnostics(),
    morningAtlasDiagnostics(),
    morningBeaconDiagnostics(),
    morningCadenceDiagnostics(),
    morningContourDiagnostics(),
    morningEchoDiagnostics(),
    morningFieldDiagnostics(),
    morningGaugeDiagnostics(),
    morningLedgerDiagnostics(),
    morningMirrorDiagnostics(),
    morningPrismDiagnostics(),
    morningPulseDiagnostics(),
    morningTallyDiagnostics(),
    narrowAtlasDiagnostics(),
    narrowBeaconDiagnostics(),
    narrowCadenceDiagnostics(),
    narrowContourDiagnostics(),
    narrowEchoDiagnostics(),
    narrowFieldDiagnostics(),
    narrowGaugeDiagnostics(),
    narrowLedgerDiagnostics(),
    narrowMirrorDiagnostics(),
    narrowPrismDiagnostics(),
    narrowPulseDiagnostics(),
    narrowTallyDiagnostics(),
    nightAtlasDiagnostics(),
    nightBeaconDiagnostics(),
    nightCadenceDiagnostics(),
    nightContourDiagnostics(),
    nightEchoDiagnostics(),
    nightFieldDiagnostics(),
    nightGaugeDiagnostics(),
    nightLedgerDiagnostics(),
    nightMirrorDiagnostics(),
    nightPrismDiagnostics(),
    nightPulseDiagnostics(),
    nightTallyDiagnostics(),
    outerAtlasDiagnostics(),
    outerBeaconDiagnostics(),
    outerCadenceDiagnostics(),
    outerContourDiagnostics(),
    outerEchoDiagnostics(),
    outerFieldDiagnostics(),
    outerGaugeDiagnostics(),
    outerLedgerDiagnostics(),
    outerMirrorDiagnostics(),
    outerPrismDiagnostics(),
    outerPulseDiagnostics(),
    outerTallyDiagnostics(),
    quarterlyAtlasDiagnostics(),
    quarterlyBeaconDiagnostics(),
    quarterlyCadenceDiagnostics(),
    quarterlyContourDiagnostics(),
    quarterlyEchoDiagnostics(),
    quarterlyFieldDiagnostics(),
    quarterlyGaugeDiagnostics(),
    quarterlyLedgerDiagnostics(),
    quarterlyMirrorDiagnostics(),
    quarterlyPrismDiagnostics(),
    quarterlyPulseDiagnostics(),
    quarterlyTallyDiagnostics(),
    quickAtlasDiagnostics(),
    quickBeaconDiagnostics(),
    quickCadenceDiagnostics(),
    quickContourDiagnostics(),
    quickEchoDiagnostics(),
    quickFieldDiagnostics(),
    quickGaugeDiagnostics(),
    quickLedgerDiagnostics(),
    quickMirrorDiagnostics(),
    quickPrismDiagnostics(),
    quickPulseDiagnostics(),
    quickTallyDiagnostics(),
    rapidAtlasDiagnostics(),
    rapidBeaconDiagnostics(),
    rapidCadenceDiagnostics(),
    rapidContourDiagnostics(),
    rapidEchoDiagnostics(),
    rapidFieldDiagnostics(),
    rapidGaugeDiagnostics(),
    rapidLedgerDiagnostics(),
    rapidMirrorDiagnostics(),
    rapidPrismDiagnostics(),
    rapidPulseDiagnostics(),
    rapidTallyDiagnostics(),
    slowAtlasDiagnostics(),
    slowBeaconDiagnostics(),
    slowCadenceDiagnostics(),
    slowContourDiagnostics(),
    slowEchoDiagnostics(),
    slowFieldDiagnostics(),
    slowGaugeDiagnostics(),
    slowLedgerDiagnostics(),
    slowMirrorDiagnostics(),
    slowPrismDiagnostics(),
    slowPulseDiagnostics(),
    slowTallyDiagnostics(),
    strictAtlasDiagnostics(),
    strictBeaconDiagnostics(),
    strictCadenceDiagnostics(),
    strictContourDiagnostics(),
    strictEchoDiagnostics(),
    strictFieldDiagnostics(),
    strictGaugeDiagnostics(),
    strictLedgerDiagnostics(),
    strictMirrorDiagnostics(),
    strictPrismDiagnostics(),
    strictPulseDiagnostics(),
    strictTallyDiagnostics(),
    weeklyAtlasDiagnostics(),
    weeklyBeaconDiagnostics(),
    weeklyCadenceDiagnostics(),
    weeklyContourDiagnostics(),
    weeklyEchoDiagnostics(),
    weeklyFieldDiagnostics(),
    weeklyGaugeDiagnostics(),
    weeklyLedgerDiagnostics(),
    weeklyMirrorDiagnostics(),
    weeklyPrismDiagnostics(),
    weeklyPulseDiagnostics(),
    weeklyTallyDiagnostics(),
    wideAtlasDiagnostics(),
    wideBeaconDiagnostics(),
    wideCadenceDiagnostics(),
    wideContourDiagnostics(),
    wideEchoDiagnostics(),
    wideFieldDiagnostics(),
    wideGaugeDiagnostics(),
    wideLedgerDiagnostics(),
    wideMirrorDiagnostics(),
    widePrismDiagnostics(),
    widePulseDiagnostics(),
    wideTallyDiagnostics(),
  ];
}

export const INSIGHT_EXPANDED_COUNT = 240;
