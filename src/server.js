require('dotenv').config();

const config = require('./config');
const { createApp } = require('./app');

const server = createApp().listen(config.PORT, config.HOST, () => {
  console.log(`HR Helper is listening on ${config.HOST}:${server.address().port}`);
});
