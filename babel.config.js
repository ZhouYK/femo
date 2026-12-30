module.exports = (api) => {
  const isCj = api.env('cj');

  return {
    comments: false,
    presets: [
      ['@babel/preset-env', {
        modules: isCj ? 'commonjs' : false,
      }],
      ['@babel/preset-react', {
        runtime: 'classic', // automatic 会引用 react/jsx-runtime，React 16.14 之前没有这个文件
      }],
    ],
    plugins: ['@babel/plugin-transform-runtime'],
  }
};
