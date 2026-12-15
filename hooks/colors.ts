// Made by packaging/apply-colors.py from colors.json. Do not edit by hand.

// Every ReSession.Ai color as six hex letters, from colors.json.
export const COLORS = {
  nameGreen: '3e823d',
  green: '4b9f4a',
  deepGreen: '2c7a2b',
  darkGray: '1d1d1f',
  quietGray: '5b6068',
  softWhite: 'fafafa',
  white: 'ffffff',
  lineGray: 'e4e4e7',
  darkPage: '1c1c1e',
  darkText: 'f5f5f7',
  darkGreen: '58b356',
  unlitDot: 'cccccc',
  buttonGray: 'ececef',
  reportGray: '6e6e73',
  chartGreen: '8cc68b',
} as const

// The meter's color sets. The first is the default.
export const METER: Record<string, { name: string; light: string[]; dark: string[] }> = {
  original: { name: 'Original', light: ['4b9f4a', 'a5ca18', 'f2cd37', 'fe8a18', 'c91a09'], dark: ['4b9f4a', 'a5ca18', 'f2cd37', 'fe8a18', 'c91a09'] },
  'color-blind-safe': { name: 'Color-blind safe', light: ['0072b2', '56b4e9', 'f0e442', 'e69f00', 'd55e00'], dark: ['3d9bd6', '7ccbf5', 'f5ec6a', 'f2b33d', 'ec7a3a'] },
  'quiet-mono': { name: 'Quiet mono', light: ['a8a8a8', '8c8c8c', '707070', '545454', 'd9480f'], dark: ['6b6b6b', '8a8a8a', 'ababab', 'd0d0d0', 'ff7a3d'] },
  ocean: { name: 'Ocean', light: ['2ec4b6', '3a9bd5', '3d6fd1', '5b4fc4', '8b2fb8'], dark: ['4fddd0', '5db3ea', '6e92e8', '8b7de0', 'b866e0'] },
}
