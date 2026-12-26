import ReactMarkdown from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";

const PLUGINS = [remarkGfm, remarkBreaks]; // tables, task lists and so on; and a line break stays one

const Link = ({ href, children }) => (href ? <a href={href} target="_blank" rel="noopener noreferrer nofollow">{children}</a> : <span>{children}</span>);
// Headings of a post rank below those of the page.
const heading = (level) => ({ children }) => <h3 className={`h${level}`}>{children}</h3>;

const COMPONENTS = {
  a: Link,
  // A picture from elsewhere would tell its server who reads the post, so it is only linked.
  img: ({ src, alt }) => <Link href={src}>{`[image: ${alt || "no description"}]`}</Link>,
  h1: heading(1), h2: heading(2), h3: heading(3), h4: heading(4), h5: heading(4), h6: heading(4),
  table: ({ children }) => <div className="table"><table>{children}</table></div>,
};

/** Text by other people as Markdown. HTML in it is not run but shown, and unsafe links lose their address. */
export const Markdown = ({ children }) => (
  <div className="md"><ReactMarkdown remarkPlugins={PLUGINS} components={COMPONENTS}>{children}</ReactMarkdown></div>
);
