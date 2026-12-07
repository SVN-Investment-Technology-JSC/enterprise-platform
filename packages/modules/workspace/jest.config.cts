const { readFileSync } = require('fs');

// Reading the SWC compilation config for the spec files
const swcJestConfig = JSON.parse(
  readFileSync(`${__dirname}/.spec.swcrc`, 'utf-8'),
);

// Disable .swcrc look-up by SWC core because we're passing in swcJestConfig ourselves
swcJestConfig.swcrc = false;

module.exports = {
  displayName: 'module-workspace',
  preset: '../../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['@swc/jest', swcJestConfig],
  },
  moduleFileExtensions: ['ts', 'js', 'html'],
  // pdfkit (xuất PDF của Trung tâm báo cáo) kéo theo fontkit và vài gói chỉ có bản ESM: để swc đổi sang CommonJS cho Jest.
  transformIgnorePatterns: [
    '/node_modules/(?!(?:\\.pnpm/[^/]+/node_modules/)?(?:fontkit|restructure|unicode-properties|unicode-trie|dfa|tiny-inflate|linebreak|fflate|brotli|png-js|@noble|@swc/helpers)/)',
  ],
  coverageDirectory: 'test-output/jest/coverage',
};
