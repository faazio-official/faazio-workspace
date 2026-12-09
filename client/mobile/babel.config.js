module.exports = function (api) {
  api.cache(true);
  const isDev = process.env.NODE_ENV !== 'production';
  return {
    presets: ['module:@react-native/babel-preset'],
    plugins: [
      // Strip console.* from release builds (JS-thread bottleneck in prod).
      // Kept before the worklets plugins, which must remain last.
      ...(isDev ? [] : ['transform-remove-console']),
      [
        'module-resolver',
        {
          alias: { '@': './src', '@data': '../../data' },
          extensions: ['.ts', '.tsx', '.js', '.jsx', '.json'],
        },
      ],
      // VisionCamera runs every frame processor inside react-native-worklets-core, which can only
      // convert a function its own plugin has marked. The delivery face gate builds one while it
      // first renders (`delivery/face/FaceGateScreen.tsx`), so a release APK without this line
      // dies on launch instead of showing the gate. See DELIVERY_PREVIEW_CRASH_AUDIT.md.
      ['react-native-worklets-core/plugin'],
      // Reanimated 4 moved its plugin to react-native-worklets; this entry re-exports it and must
      // stay last.
      'react-native-reanimated/plugin',
    ],
  };
};
