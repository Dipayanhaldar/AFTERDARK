import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: [
      'dist/**/*',
      'guest-site/**/*',
      'android/**/*',
      'node_modules/**/*',
      'src/**/*',
      'api/**/*',
      'scripts/**/*',
      'server.js',
      'vite.config.js'
    ]
  },
  firebaseRulesPlugin.configs['flat/recommended']
];
