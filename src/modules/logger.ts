import pino from 'pino'

export const logger = pino({
  level: process.env.NRS_QUIET === '1' ? 'silent' : 'debug',
  transport: {
    target: 'pino-pretty',
    options: {
      colorize: true,
      translateTime: `SYS:mm-dd HH:MM:ss.l`,
      ignore: 'pid,hostname',
    },
  },
})
