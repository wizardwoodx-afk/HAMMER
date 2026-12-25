export interface ForecastInput { readonly remainingSpoons: number; readonly observedWeeklySpoons: number; readonly deadlineAt: number; }
export interface ForecastReport { readonly moduleId: string; readonly band: 'on-time' | 'at-risk' | 'late'; readonly requiredWeeklySpoons: number; readonly ratio: number; readonly lines: readonly string[]; readonly at: number; }
