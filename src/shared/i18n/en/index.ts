import { app } from './app'
import { bridge } from './bridge'
import { main } from './main'

export const en = { ...app, ...bridge, ...main }
