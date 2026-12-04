import { AngularAppEngine, createRequestHandler } from '@angular/ssr';

const engine = new AngularAppEngine({
  allowedHosts: ['localhost', '127.0.0.1', 'surtironda-dev.lynxpardelle.com',
    'surtironda-testing.lynxpardelle.com', 'surtironda.lynxpardelle.com'],
});

export const reqHandler = createRequestHandler((request) => engine.handle(request));
