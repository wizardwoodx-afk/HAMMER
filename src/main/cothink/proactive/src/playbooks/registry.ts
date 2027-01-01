/**
 * Registry (all waves)
 */

import { morningBriefPlaybook, MorningBriefRunner } from './morning-brief';
import { eveningReviewPlaybook, EveningReviewRunner } from './evening-review';
import { overdueRescuePlaybook, OverdueRescueRunner } from './overdue-rescue';
import { energyPeakClaimPlaybook, EnergyPeakClaimRunner } from './energy-peak-claim';
import { lowEnergyProtectPlaybook, LowEnergyProtectRunner } from './low-energy-protect';
import { calendarEdgePrepPlaybook, CalendarEdgePrepRunner } from './calendar-edge-prep';
import { stalledUserCheckinPlaybook, StalledUserCheckinRunner } from './stalled-user-checkin';
import { backlogPrunePlaybook, BacklogPruneRunner } from './backlog-prune';
import { focusBlockOfferPlaybook, FocusBlockOfferRunner } from './focus-block-offer';
import { midweekPlanTunePlaybook, MidweekPlanTuneRunner } from './midweek-plan-tune';
import { hydrationNudgePlaybook, HydrationNudgeRunner } from './hydration-nudge';
import { postureCuePlaybook, PostureCueRunner } from './posture-cue';
import { standupPrepPlaybook, StandupPrepRunner } from './standup-prep';
import { weeklyReviewInvitePlaybook, WeeklyReviewInviteRunner } from './weekly-review-invite';
import { captureOrganizePlaybook, CaptureOrganizeRunner } from './capture-organize';
import { memoryConsolidatePlaybook, MemoryConsolidateRunner } from './memory-consolidate';
import { spoonCheckPlaybook, SpoonCheckRunner } from './spoon-check';
import { burnoutGuardPlaybook, BurnoutGuardRunner } from './burnout-guard';
import { deadline72hPlaybook, Deadline72hRunner } from './deadline-72h';
import { goalWeeklyPulsePlaybook, GoalWeeklyPulseRunner } from './goal-weekly-pulse';
import { contactWarmPlaybook, ContactWarmRunner } from './contact-warm';
import { emailZeroInvitePlaybook, EmailZeroInviteRunner } from './email-zero-invite';
import { subscriptionScanPlaybook, SubscriptionScanRunner } from './subscription-scan';
import { backupVerifyPlaybook, BackupVerifyRunner } from './backup-verify';
import { homeWalkthroughPlaybook, HomeWalkthroughRunner } from './home-walkthrough';
import { financeMinutePlaybook, FinanceMinuteRunner } from './finance-minute';
import { studyRecallPromptPlaybook, StudyRecallPromptRunner } from './study-recall-prompt';
import { fitnessReadinessPlaybook, FitnessReadinessRunner } from './fitness-readiness';
import { sleepRoutineArmPlaybook, SleepRoutineArmRunner } from './sleep-routine-arm';
import { meditationInvitePlaybook, MeditationInviteRunner } from './meditation-invite';
import { moodCheckInPlaybook, MoodCheckInRunner } from './mood-check-in';
import { learnReviewQueuePlaybook, LearnReviewQueueRunner } from './learn-review-queue';
import { projectBlockGuardPlaybook, ProjectBlockGuardRunner } from './project-block-guard';
import { meetingDebriefPlaybook, MeetingDebriefRunner } from './meeting-debrief';
import { callNotesOrganizePlaybook, CallNotesOrganizeRunner } from './call-notes-organize';
import { screenFactSweepPlaybook, ScreenFactSweepRunner } from './screen-fact-sweep';
import { dayBundleSummarizePlaybook, DayBundleSummarizeRunner } from './day-bundle-summarize';
import { quietHoursArmPlaybook, QuietHoursArmRunner } from './quiet-hours-arm';
import { mondayKickoffPlaybook, MondayKickoffRunner } from './monday-kickoff';
import { fridayClosePlaybook, FridayCloseRunner } from './friday-close';
import { travelPrepPlaybook, TravelPrepRunner } from './travel-prep';
import { giftOccasionWatchPlaybook, GiftOccasionWatchRunner } from './gift-occasion-watch';
import { skillPracticeInvitePlaybook, SkillPracticeInviteRunner } from './skill-practice-invite';
import { languageDrillInvitePlaybook, LanguageDrillInviteRunner } from './language-drill-invite';
import { creativeBlockInvitePlaybook, CreativeBlockInviteRunner } from './creative-block-invite';
import { householdResetPlaybook, HouseholdResetRunner } from './household-reset';
import { adminBatchInvitePlaybook, AdminBatchInviteRunner } from './admin-batch-invite';
import { documentChasePlaybook, DocumentChaseRunner } from './document-chase';
import { applianceCarePlaybook, ApplianceCareRunner } from './appliance-care';
import { deviceUpdatePlaybook, DeviceUpdateRunner } from './device-update';
import { carCarePlaybook, CarCareRunner } from './car-care';
import { healthScreeningPlaybook, HealthScreeningRunner } from './health-screening';
import { medicationRefillPlaybook, MedicationRefillRunner } from './medication-refill';
import { insuranceRenewalPlaybook, InsuranceRenewalRunner } from './insurance-renewal';
import { taxEnvelopePlaybook, TaxEnvelopeRunner } from './tax-envelope';
import { evolveWeeklyReviewPlaybook, EvolveWeeklyReviewRunner } from './evolve-weekly-review';
import { strategyBlendTunePlaybook, StrategyBlendTuneRunner } from './strategy-blend-tune';
import { guardianTunePlaybook, GuardianTuneRunner } from './guardian-tune';
import { privacySweepPlaybook, PrivacySweepRunner } from './privacy-sweep';
import { preTripChecklistRunPlaybook, PreTripChecklistRunRunner } from './pre-trip-checklist-run';
import { postTripRecoveryPlaybook, PostTripRecoveryRunner } from './post-trip-recovery';
import { preExamWeekArmPlaybook, PreExamWeekArmRunner } from './pre-exam-week-arm';
import { postExamDecompressPlaybook, PostExamDecompressRunner } from './post-exam-decompress';
import { preLaunchWeekArmPlaybook, PreLaunchWeekArmRunner } from './pre-launch-week-arm';
import { postLaunchReviewPlaybook, PostLaunchReviewRunner } from './post-launch-review';
import { preInterviewDayArmPlaybook, PreInterviewDayArmRunner } from './pre-interview-day-arm';
import { postInterviewDebriefPlaybook, PostInterviewDebriefRunner } from './post-interview-debrief';
import { prePresentationArmPlaybook, PrePresentationArmRunner } from './pre-presentation-arm';
import { postPresentationDebriefPlaybook, PostPresentationDebriefRunner } from './post-presentation-debrief';
import { preHolidayHostingArmPlaybook, PreHolidayHostingArmRunner } from './pre-holiday-hosting-arm';
import { postHolidayResetPlaybook, PostHolidayResetRunner } from './post-holiday-reset';
import { preMoveWeekArmPlaybook, PreMoveWeekArmRunner } from './pre-move-week-arm';
import { postMoveSetupPlaybook, PostMoveSetupRunner } from './post-move-setup';
import { preNewJobArmPlaybook, PreNewJobArmRunner } from './pre-new-job-arm';
import { postFirstWeekReviewPlaybook, PostFirstWeekReviewRunner } from './post-first-week-review';
import { preConferenceArmPlaybook, PreConferenceArmRunner } from './pre-conference-arm';
import { postConferenceHarvestPlaybook, PostConferenceHarvestRunner } from './post-conference-harvest';
import { preDeadlineWeekArmPlaybook, PreDeadlineWeekArmRunner } from './pre-deadline-week-arm';
import { postDeadlineRecoveryPlaybook, PostDeadlineRecoveryRunner } from './post-deadline-recovery';
import { preRaceWeekArmPlaybook, PreRaceWeekArmRunner } from './pre-race-week-arm';
import { postRaceRecoveryPlaybook, PostRaceRecoveryRunner } from './post-race-recovery';
import { preTherapySessionPlaybook, PreTherapySessionRunner } from './pre-therapy-session';
import { postTherapyIntegrationPlaybook, PostTherapyIntegrationRunner } from './post-therapy-integration';
import { preDoctorVisitPlaybook, PreDoctorVisitRunner } from './pre-doctor-visit';
import { postDoctorFollowupPlaybook, PostDoctorFollowupRunner } from './post-doctor-followup';
import { preFamilyEventArmPlaybook, PreFamilyEventArmRunner } from './pre-family-event-arm';
import { postFamilyEventDebriefPlaybook, PostFamilyEventDebriefRunner } from './post-family-event-debrief';
import { preMovingSalePlaybook, PreMovingSaleRunner } from './pre-moving-sale';
import { postMovingSalePlaybook, PostMovingSaleRunner } from './post-moving-sale';
import { preRelocationResearchPlaybook, PreRelocationResearchRunner } from './pre-relocation-research';
import { postRelocationSetupPlaybook, PostRelocationSetupRunner } from './post-relocation-setup';
import { preTaxSeasonArmPlaybook, PreTaxSeasonArmRunner } from './pre-tax-season-arm';
import { postTaxSeasonClosePlaybook, PostTaxSeasonCloseRunner } from './post-tax-season-close';
import { preReviewSeasonArmPlaybook, PreReviewSeasonArmRunner } from './pre-review-season-arm';
import { postReviewSeasonFilePlaybook, PostReviewSeasonFileRunner } from './post-review-season-file';
import { preSemesterArmPlaybook, PreSemesterArmRunner } from './pre-semester-arm';
import { postSemesterClosePlaybook, PostSemesterCloseRunner } from './post-semester-close';
import { preProjectKickoffPlaybook, PreProjectKickoffRunner } from './pre-project-kickoff';
import { postProjectRetroPlaybook, PostProjectRetroRunner } from './post-project-retro';
import { preCreativeBlockResetPlaybook, PreCreativeBlockResetRunner } from './pre-creative-block-reset';
import { dayStartLitePlaybook, DayStartLiteRunner } from './day-start-lite';
import { dayEndLitePlaybook, DayEndLiteRunner } from './day-end-lite';
import { weekStartLitePlaybook, WeekStartLiteRunner } from './week-start-lite';
import { weekEndLitePlaybook, WeekEndLiteRunner } from './week-end-lite';
import { monthOpenBriefPlaybook, MonthOpenBriefRunner } from './month-open-brief';
import { monthCloseReviewPlaybook, MonthCloseReviewRunner } from './month-close-review';
import { quarterOpenDeckPlaybook, QuarterOpenDeckRunner } from './quarter-open-deck';
import { quarterCloseDeckPlaybook, QuarterCloseDeckRunner } from './quarter-close-deck';
import { yearOpenLetterPlaybook, YearOpenLetterRunner } from './year-open-letter';
import { yearCloseLetterPlaybook, YearCloseLetterRunner } from './year-close-letter';
import { seasonOpenPrepPlaybook, SeasonOpenPrepRunner } from './season-open-prep';
import { seasonClosePrepPlaybook, SeasonClosePrepRunner } from './season-close-prep';
import { semesterOpenPrepPlaybook, SemesterOpenPrepRunner } from './semester-open-prep';
import { semesterClosePrepPlaybook, SemesterClosePrepRunner } from './semester-close-prep';
import { projectOpenKickoffPlaybook, ProjectOpenKickoffRunner } from './project-open-kickoff';
import { projectCloseRetroPlaybook, ProjectCloseRetroRunner } from './project-close-retro';
import { tripOpenPrepPlaybook, TripOpenPrepRunner } from './trip-open-prep';
import { tripCloseFilePlaybook, TripCloseFileRunner } from './trip-close-file';
import { eventOpenPrepPlaybook, EventOpenPrepRunner } from './event-open-prep';
import { eventCloseDebriefPlaybook, EventCloseDebriefRunner } from './event-close-debrief';
import { examOpenCountdownPlaybook, ExamOpenCountdownRunner } from './exam-open-countdown';
import { examCloseRecoveryPlaybook, ExamCloseRecoveryRunner } from './exam-close-recovery';
import { interviewOpenPrepPlaybook, InterviewOpenPrepRunner } from './interview-open-prep';
import { interviewCloseDebriefPlaybook, InterviewCloseDebriefRunner } from './interview-close-debrief';
import { presentationOpenPrepPlaybook, PresentationOpenPrepRunner } from './presentation-open-prep';
import { presentationCloseDebriefPlaybook, PresentationCloseDebriefRunner } from './presentation-close-debrief';
import { movingOpenPrepPlaybook, MovingOpenPrepRunner } from './moving-open-prep';
import { movingCloseSetupPlaybook, MovingCloseSetupRunner } from './moving-close-setup';
import { jobOpenOnboardingPlaybook, JobOpenOnboardingRunner } from './job-open-onboarding';
import { jobCloseExitPlaybook, JobCloseExitRunner } from './job-close-exit';
import { courseOpenPlanPlaybook, CourseOpenPlanRunner } from './course-open-plan';
import { courseCloseReviewPlaybook, CourseCloseReviewRunner } from './course-close-review';
import { bookOpenPlanPlaybook, BookOpenPlanRunner } from './book-open-plan';
import { bookCloseNotesPlaybook, BookCloseNotesRunner } from './book-close-notes';
import { habitOpenDesignPlaybook, HabitOpenDesignRunner } from './habit-open-design';
import { habitCloseAuditPlaybook, HabitCloseAuditRunner } from './habit-close-audit';
import { goalOpenCharterPlaybook, GoalOpenCharterRunner } from './goal-open-charter';
import { goalCloseEulogyPlaybook, GoalCloseEulogyRunner } from './goal-close-eulogy';
import { seasonResetRitualPlaybook, SeasonResetRitualRunner } from './season-reset-ritual';
import { modeSwitchRitualPlaybook, ModeSwitchRitualRunner } from './mode-switch-ritual';

/** Every entry, in registration order. */
export const ALL_PLAYBOOKS = [
  morningBriefPlaybook,
  eveningReviewPlaybook,
  overdueRescuePlaybook,
  energyPeakClaimPlaybook,
  lowEnergyProtectPlaybook,
  calendarEdgePrepPlaybook,
  stalledUserCheckinPlaybook,
  backlogPrunePlaybook,
  focusBlockOfferPlaybook,
  midweekPlanTunePlaybook,
  hydrationNudgePlaybook,
  postureCuePlaybook,
  standupPrepPlaybook,
  weeklyReviewInvitePlaybook,
  captureOrganizePlaybook,
  memoryConsolidatePlaybook,
  spoonCheckPlaybook,
  burnoutGuardPlaybook,
  deadline72hPlaybook,
  goalWeeklyPulsePlaybook,
  contactWarmPlaybook,
  emailZeroInvitePlaybook,
  subscriptionScanPlaybook,
  backupVerifyPlaybook,
  homeWalkthroughPlaybook,
  financeMinutePlaybook,
  studyRecallPromptPlaybook,
  fitnessReadinessPlaybook,
  sleepRoutineArmPlaybook,
  meditationInvitePlaybook,
  moodCheckInPlaybook,
  learnReviewQueuePlaybook,
  projectBlockGuardPlaybook,
  meetingDebriefPlaybook,
  callNotesOrganizePlaybook,
  screenFactSweepPlaybook,
  dayBundleSummarizePlaybook,
  quietHoursArmPlaybook,
  mondayKickoffPlaybook,
  fridayClosePlaybook,
  travelPrepPlaybook,
  giftOccasionWatchPlaybook,
  skillPracticeInvitePlaybook,
  languageDrillInvitePlaybook,
  creativeBlockInvitePlaybook,
  householdResetPlaybook,
  adminBatchInvitePlaybook,
  documentChasePlaybook,
  applianceCarePlaybook,
  deviceUpdatePlaybook,
  carCarePlaybook,
  healthScreeningPlaybook,
  medicationRefillPlaybook,
  insuranceRenewalPlaybook,
  taxEnvelopePlaybook,
  evolveWeeklyReviewPlaybook,
  strategyBlendTunePlaybook,
  guardianTunePlaybook,
  privacySweepPlaybook,
  preTripChecklistRunPlaybook,
  postTripRecoveryPlaybook,
  preExamWeekArmPlaybook,
  postExamDecompressPlaybook,
  preLaunchWeekArmPlaybook,
  postLaunchReviewPlaybook,
  preInterviewDayArmPlaybook,
  postInterviewDebriefPlaybook,
  prePresentationArmPlaybook,
  postPresentationDebriefPlaybook,
  preHolidayHostingArmPlaybook,
  postHolidayResetPlaybook,
  preMoveWeekArmPlaybook,
  postMoveSetupPlaybook,
  preNewJobArmPlaybook,
  postFirstWeekReviewPlaybook,
  preConferenceArmPlaybook,
  postConferenceHarvestPlaybook,
  preDeadlineWeekArmPlaybook,
  postDeadlineRecoveryPlaybook,
  preRaceWeekArmPlaybook,
  postRaceRecoveryPlaybook,
  preTherapySessionPlaybook,
  postTherapyIntegrationPlaybook,
  preDoctorVisitPlaybook,
  postDoctorFollowupPlaybook,
  preFamilyEventArmPlaybook,
  postFamilyEventDebriefPlaybook,
  preMovingSalePlaybook,
  postMovingSalePlaybook,
  preRelocationResearchPlaybook,
  postRelocationSetupPlaybook,
  preTaxSeasonArmPlaybook,
  postTaxSeasonClosePlaybook,
  preReviewSeasonArmPlaybook,
  postReviewSeasonFilePlaybook,
  preSemesterArmPlaybook,
  postSemesterClosePlaybook,
  preProjectKickoffPlaybook,
  postProjectRetroPlaybook,
  preCreativeBlockResetPlaybook,
  dayStartLitePlaybook,
  dayEndLitePlaybook,
  weekStartLitePlaybook,
  weekEndLitePlaybook,
  monthOpenBriefPlaybook,
  monthCloseReviewPlaybook,
  quarterOpenDeckPlaybook,
  quarterCloseDeckPlaybook,
  yearOpenLetterPlaybook,
  yearCloseLetterPlaybook,
  seasonOpenPrepPlaybook,
  seasonClosePrepPlaybook,
  semesterOpenPrepPlaybook,
  semesterClosePrepPlaybook,
  projectOpenKickoffPlaybook,
  projectCloseRetroPlaybook,
  tripOpenPrepPlaybook,
  tripCloseFilePlaybook,
  eventOpenPrepPlaybook,
  eventCloseDebriefPlaybook,
  examOpenCountdownPlaybook,
  examCloseRecoveryPlaybook,
  interviewOpenPrepPlaybook,
  interviewCloseDebriefPlaybook,
  presentationOpenPrepPlaybook,
  presentationCloseDebriefPlaybook,
  movingOpenPrepPlaybook,
  movingCloseSetupPlaybook,
  jobOpenOnboardingPlaybook,
  jobCloseExitPlaybook,
  courseOpenPlanPlaybook,
  courseCloseReviewPlaybook,
  bookOpenPlanPlaybook,
  bookCloseNotesPlaybook,
  habitOpenDesignPlaybook,
  habitCloseAuditPlaybook,
  goalOpenCharterPlaybook,
  goalCloseEulogyPlaybook,
  seasonResetRitualPlaybook,
  modeSwitchRitualPlaybook,
] as const;

export const ALL_PLAYBOOK_RUNNERS = [
  new MorningBriefRunner(),
  new EveningReviewRunner(),
  new OverdueRescueRunner(),
  new EnergyPeakClaimRunner(),
  new LowEnergyProtectRunner(),
  new CalendarEdgePrepRunner(),
  new StalledUserCheckinRunner(),
  new BacklogPruneRunner(),
  new FocusBlockOfferRunner(),
  new MidweekPlanTuneRunner(),
  new HydrationNudgeRunner(),
  new PostureCueRunner(),
  new StandupPrepRunner(),
  new WeeklyReviewInviteRunner(),
  new CaptureOrganizeRunner(),
  new MemoryConsolidateRunner(),
  new SpoonCheckRunner(),
  new BurnoutGuardRunner(),
  new Deadline72hRunner(),
  new GoalWeeklyPulseRunner(),
  new ContactWarmRunner(),
  new EmailZeroInviteRunner(),
  new SubscriptionScanRunner(),
  new BackupVerifyRunner(),
  new HomeWalkthroughRunner(),
  new FinanceMinuteRunner(),
  new StudyRecallPromptRunner(),
  new FitnessReadinessRunner(),
  new SleepRoutineArmRunner(),
  new MeditationInviteRunner(),
  new MoodCheckInRunner(),
  new LearnReviewQueueRunner(),
  new ProjectBlockGuardRunner(),
  new MeetingDebriefRunner(),
  new CallNotesOrganizeRunner(),
  new ScreenFactSweepRunner(),
  new DayBundleSummarizeRunner(),
  new QuietHoursArmRunner(),
  new MondayKickoffRunner(),
  new FridayCloseRunner(),
  new TravelPrepRunner(),
  new GiftOccasionWatchRunner(),
  new SkillPracticeInviteRunner(),
  new LanguageDrillInviteRunner(),
  new CreativeBlockInviteRunner(),
  new HouseholdResetRunner(),
  new AdminBatchInviteRunner(),
  new DocumentChaseRunner(),
  new ApplianceCareRunner(),
  new DeviceUpdateRunner(),
  new CarCareRunner(),
  new HealthScreeningRunner(),
  new MedicationRefillRunner(),
  new InsuranceRenewalRunner(),
  new TaxEnvelopeRunner(),
  new EvolveWeeklyReviewRunner(),
  new StrategyBlendTuneRunner(),
  new GuardianTuneRunner(),
  new PrivacySweepRunner(),
  new PreTripChecklistRunRunner(),
  new PostTripRecoveryRunner(),
  new PreExamWeekArmRunner(),
  new PostExamDecompressRunner(),
  new PreLaunchWeekArmRunner(),
  new PostLaunchReviewRunner(),
  new PreInterviewDayArmRunner(),
  new PostInterviewDebriefRunner(),
  new PrePresentationArmRunner(),
  new PostPresentationDebriefRunner(),
  new PreHolidayHostingArmRunner(),
  new PostHolidayResetRunner(),
  new PreMoveWeekArmRunner(),
  new PostMoveSetupRunner(),
  new PreNewJobArmRunner(),
  new PostFirstWeekReviewRunner(),
  new PreConferenceArmRunner(),
  new PostConferenceHarvestRunner(),
  new PreDeadlineWeekArmRunner(),
  new PostDeadlineRecoveryRunner(),
  new PreRaceWeekArmRunner(),
  new PostRaceRecoveryRunner(),
  new PreTherapySessionRunner(),
  new PostTherapyIntegrationRunner(),
  new PreDoctorVisitRunner(),
  new PostDoctorFollowupRunner(),
  new PreFamilyEventArmRunner(),
  new PostFamilyEventDebriefRunner(),
  new PreMovingSaleRunner(),
  new PostMovingSaleRunner(),
  new PreRelocationResearchRunner(),
  new PostRelocationSetupRunner(),
  new PreTaxSeasonArmRunner(),
  new PostTaxSeasonCloseRunner(),
  new PreReviewSeasonArmRunner(),
  new PostReviewSeasonFileRunner(),
  new PreSemesterArmRunner(),
  new PostSemesterCloseRunner(),
  new PreProjectKickoffRunner(),
  new PostProjectRetroRunner(),
  new PreCreativeBlockResetRunner(),
  new DayStartLiteRunner(),
  new DayEndLiteRunner(),
  new WeekStartLiteRunner(),
  new WeekEndLiteRunner(),
  new MonthOpenBriefRunner(),
  new MonthCloseReviewRunner(),
  new QuarterOpenDeckRunner(),
  new QuarterCloseDeckRunner(),
  new YearOpenLetterRunner(),
  new YearCloseLetterRunner(),
  new SeasonOpenPrepRunner(),
  new SeasonClosePrepRunner(),
  new SemesterOpenPrepRunner(),
  new SemesterClosePrepRunner(),
  new ProjectOpenKickoffRunner(),
  new ProjectCloseRetroRunner(),
  new TripOpenPrepRunner(),
  new TripCloseFileRunner(),
  new EventOpenPrepRunner(),
  new EventCloseDebriefRunner(),
  new ExamOpenCountdownRunner(),
  new ExamCloseRecoveryRunner(),
  new InterviewOpenPrepRunner(),
  new InterviewCloseDebriefRunner(),
  new PresentationOpenPrepRunner(),
  new PresentationCloseDebriefRunner(),
  new MovingOpenPrepRunner(),
  new MovingCloseSetupRunner(),
  new JobOpenOnboardingRunner(),
  new JobCloseExitRunner(),
  new CourseOpenPlanRunner(),
  new CourseCloseReviewRunner(),
  new BookOpenPlanRunner(),
  new BookCloseNotesRunner(),
  new HabitOpenDesignRunner(),
  new HabitCloseAuditRunner(),
  new GoalOpenCharterRunner(),
  new GoalCloseEulogyRunner(),
  new SeasonResetRitualRunner(),
  new ModeSwitchRitualRunner(),
] as const;

export const PLAYBOOK_COUNT = ALL_PLAYBOOKS.length;
