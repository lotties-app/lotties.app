/**
 * A text button under a bottle limit field, lined up with its label: its padding hangs into the
 * gutter (a shift, not a margin: Stack resets its children's margins).
 */
export const RESET_BUTTON_SX = {
  alignSelf: 'flex-start',
  minHeight: 44,
  px: 1,
  position: 'relative',
  left: -8,
} as const;
