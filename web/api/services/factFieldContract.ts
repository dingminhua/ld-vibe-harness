export const FACT_TYPES = ['pitfall', 'intent', 'norm'] as const

export type FactType = (typeof FACT_TYPES)[number]
export type FieldExpectation = 'string' | 'number' | 'array' | 'object'

export type ObjectShape = Readonly<{
  requiredKeys?: readonly string[]
  nonEmptyKeys?: readonly string[]
}>

export type FactFieldContract = Readonly<Record<string, Readonly<{
  fieldKey: string
  expected: FieldExpectation
  required: boolean
  objectShape?: ObjectShape
}>>>

const field = (fieldKey: string, expected: FieldExpectation, required: boolean) =>
  ({ fieldKey, expected, required })

const common = {
  object_uid: field('object-uid', 'string', false),
  object_id: field('object-id', 'string', true),
  fact_type_key: field('fact-type-key', 'string', true),
  title: field('title', 'string', true),
  status: field('status', 'string', true),
  created_at: field('created-at', 'string', true),
  paths: field('paths', 'array', false),
  change_log: field('change-log', 'array', false),
  urls: field('urls', 'array', false),
  relations: field('relations', 'array', false),
} as const

export const FACT_FIELD_CONTRACT: Record<FactType, FactFieldContract> = {
  pitfall: {
    ...common,
    scope: field('pitfall-scope', 'string', false),
    trigger_signal: field('pitfall-trigger-signal', 'string', false),
    symbols: field('pitfall-symbols', 'array', false),
    retired_at: field('retired-at', 'string', false),
    superseded_by: field('pitfall-superseded-by', 'string', false),
    disposition: field('pitfall-disposition', 'string', false),
    report_body: field('pitfall-report-body', 'string', false),
  },
  intent: {
    object_uid: field('object-uid', 'string', false),
    object_id: field('object-id', 'string', true),
    fact_type_key: field('fact-type-key', 'string', true),
    title: field('title', 'string', true),
    status: field('status', 'string', true),
    created_at: field('created-at', 'string', true),
    paths: field('paths', 'array', false),
    change_log: field('change-log', 'array', false),
    urls: field('urls', 'array', false),
    relations: field('relations', 'array', false),
    question: field('intent-question', 'string', false),
    scope_boundary: field('intent-scope-boundary', 'string', false),
    purpose: field('intent-purpose', 'string', false),
    summary: field('current-summary', 'string', false),
    evolution: field('evolution', 'array', false),
    refs: field('intent-refs', 'array', false),
    priority: field('priority', 'string', false),
    disposition: field('intent-disposition', 'string', false),
    report_body: field('intent-report-body', 'string', false),
  },
  norm: {
    ...common,
    direction_key: field('norm-direction-key', 'string', false),
    when_to_read: field('norm-when-to-read', 'string', false),
    retirement_reason: field('retirement-reason', 'string', false),
    retired_at: field('retired-at', 'string', false),
    report_body: field('norm-body', 'string', false),
  },
}

export const FACT_LIST_FIELD_NAMES: Record<FactType, readonly string[]> = {
  pitfall: Object.keys(FACT_FIELD_CONTRACT.pitfall).filter((f) => f !== 'report_body'),
  intent: Object.keys(FACT_FIELD_CONTRACT.intent).filter((f) => f !== 'report_body'),
  norm: Object.keys(FACT_FIELD_CONTRACT.norm).filter((f) => f !== 'report_body'),
}

export const FACT_TERMINAL_STATUSES: Record<FactType, readonly string[]> = {
  pitfall: ['retired', 'discarded'],
  intent: ['done', 'dropped', 'implemented', 'discarded'],
  norm: ['retired'],
}

export const FACT_TYPE_DIR_NAMES: Record<FactType, string> = {
  pitfall: 'pitfalls',
  intent: 'intents',
  norm: 'norms',
}
