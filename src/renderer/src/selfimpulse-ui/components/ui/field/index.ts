/**
 * SelfImpulse — Field barrel. The form block architecture: root owns
 * the wiring ids, controls consume useField() for describedby wiring.
 */
export {
  Field,
  FieldRoot,
  FieldLabel,
  FieldHint,
  FieldError,
  FieldContent,
  useField
} from './field'
export type {
  FieldProps,
  FieldLabelProps,
  FieldHintProps,
  FieldErrorProps,
  FieldContentProps,
  FieldControlState
} from './field'
