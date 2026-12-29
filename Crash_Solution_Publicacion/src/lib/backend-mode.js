import { createPhpApi } from './php-api.js'
import { createPhpServices } from './php-services.js'

export const isPhpBackend = import.meta.env?.VITE_MITALLER_BACKEND === 'php'
// Fail closed if the PHP build is misconfigured. Never silently switch databases.
export const phpApi = isPhpBackend ? createPhpApi({
  endpoint: import.meta.env?.VITE_MITALLER_PHP_ENDPOINT
}) : null
export const phpServices = phpApi ? createPhpServices(phpApi) : null
