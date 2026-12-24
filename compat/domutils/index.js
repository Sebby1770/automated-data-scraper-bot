// Cheerio 1.x still loads css-select 5 and cheerio-select 2. They expect
// domutils to re-export domhandler's node guards, which v4 no longer does.
// Keep traversal in the patched package. Remove this bridge and the npm
// override once those consumers use domhandler directly.
export * from "domutils-v4";
export { isTag, isCDATA, isText, isComment, isDocument, hasChildren } from "domhandler";
