import { writeToken } from './token';

writeToken(process.env)
    .then((code) => {
        process.exitCode = code;
    })
    .catch(() => {
        console.error('The token job failed unexpectedly.');
        process.exitCode = 1;
    });
