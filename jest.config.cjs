// Lexical and its signals dependency publish ESM. Compile those packages for the Jest CJS runtime.
const lexicalEsm = '[/\\\\]node_modules[/\\\\]';
const lexicalPackage = '(?:lexical|@lexical|@preact[/\\\\]signals-core)[/\\\\]';

/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  transform: {
    [`${lexicalEsm}${lexicalPackage}.+\\.js$`]: [
      'ts-jest',
      { tsconfig: { allowJs: true, module: 'CommonJS', moduleResolution: 'node' } },
    ],
  },
  transformIgnorePatterns: [`${lexicalEsm}(?!${lexicalPackage})`, '\\.pnp\\.[^\\\\/]+$'],
  testEnvironment: '<rootDir>/jest.environment.cjs',
  moduleNameMapper: {
    '\\.css$': '<rootDir>/src/test-utils/style-mock.cjs',
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  roots: ['<rootDir>/src', '<rootDir>/scripts'],
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
};
