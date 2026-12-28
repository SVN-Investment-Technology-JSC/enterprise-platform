const { readFileSync } = require('fs');

// Reading the SWC compilation config for the spec files
const swcJestConfig = JSON.parse(
  readFileSync(`${__dirname}/.spec.swcrc`, 'utf-8'),
);

// Disable .swcrc look-up by SWC core because we're passing in swcJestConfig ourselves
swcJestConfig.swcrc = false;

module.exports = {
  displayName: 'platform-connect',
  preset: '../../../jest.preset.js',
  testEnvironment: 'node',
  transform: {
    '^.+\\.[tj]s$': ['@swc/jest', swcJestConfig],
  },
  // jose (nạp qua platform-identity) chỉ có bản ESM; pdfkit (xuất PDF cuộc trò chuyện) kéo theo fontkit và vài gói chỉ có bản ESM.
  transformIgnorePatterns: ['node_modules/(?!\\.pnpm|jose|fontkit|restructure|unicode-properties|unicode-trie|dfa|tiny-inflate|linebreak|fflate|brotli|png-js|@noble|@swc/helpers)'],
  moduleFileExtensions: ['ts', 'js', 'html'],
  coverageDirectory: 'test-output/jest/coverage',
};

