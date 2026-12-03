const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const root = path.resolve(__dirname, '..');
const config = getDefaultConfig(__dirname);
config.watchFolders = [root];
// The library from its TypeScript sources, and one copy of each dependency: the example's.
config.resolver.blockList = [new RegExp(`^${path.join(root, 'node_modules').replace(/[/\\.]/g, '\\$&')}/`)];
config.resolver.nodeModulesPaths = [path.join(__dirname, 'node_modules')];
config.resolver.resolveRequest = (context, name, platform) =>
  name === '@codingducksrl/react-native-passport-reader'
    ? { type: 'sourceFile', filePath: path.join(root, 'src/index.ts') }
    : context.resolveRequest(context, name, platform);

module.exports = config;
