import { api } from "../api";
import { nameOf, refresh, useData, when } from "../data";
import { print } from "../output";
import { Field, Form, Loaded, Note, Panel, Submit } from "../ui";

export function Feed() {
  const feed = useData("feed");
  return (
    <>
      <Panel title="New post" info="Visible to all friends">
        <Form className="body" onAction={async (values, clear) => {
          await api("POST", "/posts", values);
          print("Posted.");
          clear();
          await refresh("feed");
        }}>
          <Field label="Text"><textarea name="content" maxLength={2000} required /></Field>
          <div><Submit kind="primary">Post</Submit></div>
        </Form>
      </Panel>
      <Panel title="Feed" info={feed.data && `${feed.data.length} shown`}>
        <Loaded query={feed}>
          {(posts) => (posts.length ? (
            <ul className="log">
              {posts.map((post) => (
                <li key={post.post_id}>
                  <div className="meta"><span>{when(post.created_at)}</span><b>{nameOf(post.author_name)}</b></div>
                  <p className="text">{post.content}</p>
                </li>
              ))}
            </ul>
          ) : <Note>No posts yet.</Note>)}
        </Loaded>
      </Panel>
    </>
  );
}
