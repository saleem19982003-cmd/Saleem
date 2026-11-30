const { Duplex } = require('node:stream');

// Send real HTTP through an in-memory socket so the tests need no open port.
function request(server, url, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        const socket = new Duplex({
            read() {},
            write(chunk, encoding, callback) {
                chunks.push(chunk);
                callback();
            },
        });
        socket.remoteAddress = '127.0.0.1';
        socket.once('error', reject);
        socket.once('finish', () => {
            const response = Buffer.concat(chunks).toString();
            const headerEnd = response.indexOf('\r\n\r\n');
            resolve({
                status: Number(response.split(' ')[1]),
                body: response.slice(headerEnd + 4),
            });
            socket.destroy();
        });
        server.emit('connection', socket);
        const payload = body === undefined ? '' : JSON.stringify(body);
        const headerLines = Object.entries({
            Host: 'localhost',
            Connection: 'close',
            ...(payload && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
            ...headers,
        }).map(([name, value]) => `${name}: ${value}\r\n`).join('');
        socket.push(`${method} ${url} HTTP/1.1\r\n${headerLines}\r\n${payload}`);
    });
}

module.exports = request;
