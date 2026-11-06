import fs from 'fs';


// Reads each file once; an unreadable one reads as undefined
const reader = (): ((file: string) => string | undefined) => {
    let texts = new Map<string, string | undefined>();

    return (file) => {
        if (!texts.has(file)) {
            let text: string | undefined;

            try {
                text = fs.readFileSync(file, 'utf8');
            }
            catch {
                text = undefined;
            }

            texts.set(file, text);
        }

        return texts.get(file);
    };
};


export default reader;
