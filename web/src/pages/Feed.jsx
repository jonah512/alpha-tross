import { useState } from "react";
import { addComment, createPost, deleteComment, deletePost, likePost, nameOf, updatePost, useComments, useData, when } from "../data";
import { Markdown } from "../Markdown";
import { print } from "../output";
import { Button, Field, Form, Loaded, Note, Panel, Submit } from "../ui";

const Comment = ({ postId, comment }) => (
  <li>
    <div className="meta">
      <span>{when(comment.created_at)}</span><b>{nameOf(comment.author_name)}</b>
      {comment.can_delete && (
        <Button kind="plain" onAction={async () => {
          if (confirm("Delete this comment?")) await deleteComment(postId, comment.comment_id);
        }}>Delete</Button>
      )}
    </div>
    <Markdown>{comment.content}</Markdown>
  </li>
);

function Comments({ postId }) {
  const query = useComments(postId);
  return (
    <div className="comments">
      <Loaded query={query}>
        {({ pages }) => (
          <>
            {query.hasNextPage && <div><Button kind="plain" onAction={() => query.fetchNextPage()}>Earlier comments</Button></div>}
            {/* Every page holds earlier comments than the one before it. */}
            <ul>{pages.toReversed().flatMap((page) => page.comments).map((c) => <Comment key={c.comment_id} postId={postId} comment={c} />)}</ul>
          </>
        )}
      </Loaded>
      <Form className="reply" onAction={async ({ content }, clear) => {
        await addComment(postId, content);
        clear();
      }}>
        <textarea name="content" maxLength={1000} required aria-label="Comment" placeholder="Write a comment" />
        <Submit>Comment</Submit>
      </Form>
    </div>
  );
}

function EditForm({ post, close }) {
  return (
    <Form className="reply" keep onAction={async ({ content }) => {
      await updatePost(post.post_id, content);
      print("Post changed.");
      close();
    }}>
      <textarea name="content" defaultValue={post.content} maxLength={2000} required autoFocus aria-label="Text of the post" />
      <div className="row"><Submit kind="primary">Save</Submit><Button kind="plain" onAction={close}>Cancel</Button></div>
    </Form>
  );
}

function Post({ post }) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  return (
    <li>
      <div className="meta">
        <span>{when(post.created_at)}</span><b>{nameOf(post.author_name)}</b>
        {post.edited_at && <span title={when(post.edited_at)}>(edited)</span>}
      </div>
      {editing ? <EditForm post={post} close={() => setEditing(false)} /> : <Markdown>{post.content}</Markdown>}
      <div className="actions">
        <Button kind="plain" aria-pressed={post.liked} aria-label={`Like, ${post.like_count} so far`}
          onAction={() => likePost(post.post_id, !post.liked)}>{`👍 ${post.like_count}`}</Button>
        <Button kind="plain" aria-expanded={open} onAction={() => setOpen(!open)}>{`Comments ${post.comment_count}`}</Button>
        {post.mine && !editing && <Button kind="plain" onAction={() => setEditing(true)}>Edit</Button>}
        {post.mine && (
          <Button kind="plain" onAction={async () => {
            if (!confirm("Delete this post with its likes and comments? This cannot be undone.")) return;
            await deletePost(post.post_id);
            print("Post deleted.");
          }}>Delete</Button>
        )}
      </div>
      {open && <Comments postId={post.post_id} />}
    </li>
  );
}

const MarkdownHint = () => (
  <details>
    <summary>Formatting</summary>
    <pre className="soft">{`# Heading        **bold**  *italic*  ~~struck~~
- list item      1. numbered item
- [ ] to do      > quote
[text](https://address)
\`code\`           three backticks around a code block`}</pre>
  </details>
);

export function Feed() {
  const feed = useData("feed");
  return (
    <>
      <Panel title="New post" info="Visible to all friends">
        <Form className="body" onAction={async ({ content }, clear) => {
          await createPost(content);
          print("Posted.");
          clear();
        }}>
          <Field label="Text (Markdown)"><textarea name="content" maxLength={2000} required /></Field>
          <MarkdownHint />
          <div><Submit kind="primary">Post</Submit></div>
        </Form>
      </Panel>
      <Panel title="Feed" info={feed.data && `${feed.data.length} shown`}>
        <Loaded query={feed}>
          {(posts) => (posts.length
            ? <ul className="log">{posts.map((post) => <Post key={post.post_id} post={post} />)}</ul>
            : <Note>No posts yet.</Note>)}
        </Loaded>
      </Panel>
    </>
  );
}
