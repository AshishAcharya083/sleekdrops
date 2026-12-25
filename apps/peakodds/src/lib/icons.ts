// The site's UI icons ([code.site-icons]): one stroked 24 x 24 drawing per
// name, rendered by components/ui/Icon.astro. A component never pastes its own
// <svg> for one of these.

/** Each icon as the path data of its strokes. */
export const ICONS = {
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  chevron: ['M6 9l6 6 6-6'],
  close: ['M6 6l12 12M18 6L6 18'],
  minus: ['M5 12h14'],
  plus: ['M12 5v14M5 12h14'],
  reset: ['M4 12a8 8 0 1 0 3-6.2M4 4v5h5'],
} as const satisfies Readonly<Record<string, readonly string[]>>;

export type IconName = keyof typeof ICONS;
