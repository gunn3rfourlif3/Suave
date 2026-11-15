// Locare (PMS0.3) carries the eslint/prettier dependencies and scripts but no
// config file, and its code was never prettier-formatted. Lint therefore checks
// correctness only ('prettier' just switches off clashing style rules):
// reformatting the copied files would bury every future PMS0.3 diff in noise
// (see PLATFORM_SYNC.md). Do not run `npm run format` over copied files.
module.exports = {
  parser: '@typescript-eslint/parser',
  parserOptions: { project: 'tsconfig.json', tsconfigRootDir: __dirname, sourceType: 'module' },
  plugins: ['@typescript-eslint/eslint-plugin'],
  extends: ['plugin:@typescript-eslint/recommended', 'prettier'],
  root: true,
  env: { node: true, jest: true },
  ignorePatterns: ['.eslintrc.js', 'dist', 'web'],
  rules: {
    '@typescript-eslint/no-explicit-any': 'off',
    '@typescript-eslint/explicit-module-boundary-types': 'off',
  },
};
