/**
 * Company Charter contract: the charter is complete and internally
 * consistent, the digest is stable and drift-sensitive, the department
 * atlas resolves, the operating system derives real reviews/standup/board
 * pack from it, and the roster it points at passes its own integrity
 * validator (the roster's own edge cases live in companyRoster.test.ts).
 */
import { describe, expect, it } from 'vitest'
import {
  COMPANY_CHARTER,
  CompanyCharterError,
  DEPARTMENTS,
  DEPARTMENT_IDS,
  boardPackShape,
  charterDigest,
  companyOperatingSystem,
  departmentById,
  departmentKpiTable,
  operatingReviews,
  standupShape
} from './companyCharter'
import { COMPANY_ROSTER, positionBySlug, validateRoster } from './companyRoster'

describe('the charter', () => {
  it('names a mission, principles, decision rights, meetings and prohibitions', () => {
    expect(COMPANY_CHARTER.mission.length).toBeGreaterThan(40)
    expect(COMPANY_CHARTER.principles.length).toBeGreaterThanOrEqual(6)
    expect(COMPANY_CHARTER.decisionRights.length).toBeGreaterThanOrEqual(6)
    expect(COMPANY_CHARTER.escalation.length).toBeGreaterThanOrEqual(5)
    expect(COMPANY_CHARTER.meetings.length).toBeGreaterThanOrEqual(6)
    expect(COMPANY_CHARTER.prohibitions.length).toBeGreaterThanOrEqual(6)
  })

  it('every decision right names a driver, approvers, an escalation and a rule', () => {
    for (const right of COMPANY_CHARTER.decisionRights) {
      expect(right.decision.trim(), right.decision).toBeTruthy()
      expect(right.driver.trim()).toBeTruthy()
      expect(right.approvers.length, right.decision).toBeGreaterThan(0)
      expect(right.escalatesTo.trim()).toBeTruthy()
      expect(right.rule.trim()).toBeTruthy()
    }
  })

  it('every escalation ladder names a rung and a human threshold', () => {
    for (const rule of COMPANY_CHARTER.escalation) {
      expect(rule.ladder.length, rule.situation).toBeGreaterThan(0)
      expect(rule.humanAfterRungs).toBeGreaterThanOrEqual(-1)
      expect(rule.humanAfterRungs).toBeLessThanOrEqual(rule.ladder.length)
    }
  })

  it('every meeting maps to a distinct cadence kind with a resolvable cast', () => {
    const kinds = COMPANY_CHARTER.meetings.map((meeting) => meeting.cadence)
    expect(new Set(kinds).size).toBe(kinds.length)
    for (const meeting of COMPANY_CHARTER.meetings) {
      expect(positionBySlug(meeting.chair), `${meeting.cadence} chair`).toBeDefined()
      for (const attendee of meeting.attendees) {
        expect(positionBySlug(attendee), `${meeting.cadence} attendee ${attendee}`).toBeDefined()
      }
      expect(meeting.agenda.length).toBeGreaterThan(0)
      expect(meeting.timeboxMinutes).toBeGreaterThan(0)
      expect(meeting.output.trim()).toBeTruthy()
    }
  })

  it('the digest is stable and drift-sensitive', () => {
    const a = charterDigest(COMPANY_CHARTER)
    const b = charterDigest(COMPANY_CHARTER)
    expect(a).toBe(b)
    expect(charterDigest({ ...COMPANY_CHARTER, mission: 'a different company' })).not.toBe(a)
    expect(charterDigest({ ...COMPANY_CHARTER, prohibitions: [] })).not.toBe(a)
  })
})

describe('the department atlas', () => {
  it('has at least a dozen departments with unique ids', () => {
    expect(DEPARTMENTS.length).toBeGreaterThanOrEqual(12)
    expect(new Set(DEPARTMENTS.map((department) => department.id)).size).toBe(DEPARTMENTS.length)
    expect(DEPARTMENT_IDS).toEqual(DEPARTMENTS.map((department) => department.id))
  })

  it('every department carries KPIs, drives, a hue and a real leader', () => {
    for (const department of DEPARTMENTS) {
      expect(department.kpis.length, department.id).toBeGreaterThan(0)
      expect(department.sharedDrives.length, department.id).toBeGreaterThan(0)
      expect(department.mandate.trim()).toBeTruthy()
      expect(department.accentHue).toBeGreaterThanOrEqual(0)
      expect(department.accentHue).toBeLessThanOrEqual(360)
      expect(positionBySlug(department.ledBy), `${department.id} head`).toBeDefined()
    }
  })

  it('looks departments up by id', () => {
    expect(departmentById('finance')?.name).toBe('Finance')
    expect(departmentById('nope')).toBeUndefined()
  })
})

describe('the operating system', () => {
  it('derives reviews from the charter', () => {
    const reviews = operatingReviews()
    expect(reviews.length).toBeGreaterThanOrEqual(2)
    for (const review of reviews) {
      expect(review.agenda.length).toBeGreaterThan(0)
      expect(positionBySlug(review.chairSlug), review.cadence).toBeDefined()
      for (const attendee of review.attendeeSlugs) {
        expect(positionBySlug(attendee), `${review.cadence} ${attendee}`).toBeDefined()
      }
      expect(departmentById(review.departmentId)).toBeDefined()
    }
  })

  it('shapes a standup and a board pack whose owners all exist', () => {
    const standup = standupShape()
    expect(standup.chairSlug).toBe('coo')
    expect(standup.attendeeSlugs.length).toBeGreaterThan(0)
    expect(standup.questions.length).toBeGreaterThan(0)
    expect(standup.secondsPerSpeaker).toBeGreaterThan(0)
    const boardPack = boardPackShape()
    expect(boardPack.chairSlug).toBe('ceo')
    expect(boardPack.sections.length).toBeGreaterThanOrEqual(6)
    for (const section of boardPack.sections) {
      expect(positionBySlug(section.ownerSlug), section.title).toBeDefined()
    }
  })

  it('composes the whole operating system in one object', () => {
    const os = companyOperatingSystem()
    expect(os.reviews).toEqual(operatingReviews())
    expect(os.standup).toEqual(standupShape())
    expect(os.boardPack).toEqual(boardPackShape())
  })

  it('renders the department KPI table for the data dashboards', () => {
    const table = departmentKpiTable()
    expect(table).toHaveLength(DEPARTMENTS.length)
    for (const row of table) {
      expect(row.headSlug).toBe(departmentById(row.departmentId)?.ledBy)
      expect(row.kpis.length).toBeGreaterThan(0)
    }
  })
})

describe('the roster the charter runs on', () => {
  it('passes its own integrity validator', () => {
    expect(validateRoster()).toBe(COMPANY_ROSTER.length)
  })

  it('is a real company: every seat has a metric-backed responsibility', () => {
    for (const position of COMPANY_ROSTER) {
      expect(position.responsibilities.length, position.slug).toBeGreaterThan(0)
      for (const responsibility of position.responsibilities) {
        expect(responsibility.area, position.slug).toBeTruthy()
        expect(responsibility.metric).toBeTruthy()
        if (responsibility.metric === 'range') {
          expect(responsibility.target).toBeGreaterThanOrEqual(0)
        } else {
          expect(responsibility.target).toBeGreaterThan(0)
        }
      }
    }
  })

  it('exposes typed failures', () => {
    const error = new CompanyCharterError('ROSTER_INVALID', 'broken')
    expect(error).toBeInstanceOf(Error)
    expect(error.code).toBe('ROSTER_INVALID')
    expect(error.name).toBe('CompanyCharterError')
  })
})
