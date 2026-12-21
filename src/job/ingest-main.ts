import { main } from './ingest';

main(process.env)
    .then((code) => {
        process.exitCode = code;
    })
    .catch(() => {
        console.error('The ingest job failed unexpectedly.');
        process.exitCode = 1;
    });
