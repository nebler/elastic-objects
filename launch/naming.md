# Naming check

Searched 2026-12-25: web search, npm, GitHub. This is not a legal opinion or a trademark search.

## Is "Elastic Objects" confusable? Yes, in two ways.

**1. Elastic, the company behind Elasticsearch.** Its [trademark page](https://www.elastic.co/legal/trademarks) lists the word "Elastic" itself, not only "Elasticsearch", and says that the marks "may not be part of any product name". "Elastic Objects" for developer infrastructure is close to that. Elastic took Amazon to court over "Elasticsearch" and [settled in 2022](https://www.elastic.co/about/press/elastic-and-amazon-reach-agreement-on-trademark-infringement-lawsuit). "Elastic" is also an ordinary word in cloud computing, so the outcome of a dispute is not something I can judge. For an unknown research repository the practical risk is small. For a product, an npm package or a company it is not. Ask a lawyer before you register anything.

**2. The term exists in this field, with a similar meaning.**

- [ElasticRMI](https://arxiv.org/abs/1909.03346) (Jayaram, Middleware 2013) is "a framework for elastic distributed objects in Java": a pool of objects that behaves as one object and grows with load. That is close enough that a reviewer will raise it. It is **missing from `research/`**.
- Researchers at TU Wien use "elastic objects" for parts of cloud software that scale at run time ([IEEE Computer, 2015](https://dsg.tuwien.ac.at/Staff/truong/publications/2015/truong-computer2015.pdf)).
- [ElasticActor](https://pacman.cs.tsinghua.edu.cn/npc2018/papers/ElasticActor.pdf) is an actor system, already in `research/landscape.md`.
- There is a small Java library named [elasticobjects](https://github.com/fluentcodes/elasticobjects) for access to object trees.

It is also hard to search for: results mix with materials physics (Abaqus) and Elasticsearch.

**In its favour:** it says what the thing does, and it is parallel to "Durable Objects". That also leans on Cloudflare's product name.

On 2026-12-25 `elastic-objects` and `@elastic-objects/runtime` returned "not found" on npm. I did not check whether the scope is free.

## Two alternatives

| | **Tillkeeper** | **Sharehold** |
|---|---|---|
| Idea | Each copy keeps a till with its own stock. The code already calls it a `Till` | Each copy holds a share |
| Fits | The part that is worth launching: shares of a limited quantity | The same, and is easier to say |
| Does not fit | Reads, merges and the moving leader | The same |
| npm, unscoped | not found | not found |
| GitHub | two small repositories of that name, no description | no repository of exactly that name in the top results |
| Collisions found | Point-of-sale products with "till" in the name: TillTech, Tillhub, Tillpoint | Shareholder and cap-table software. Search engines read it as "shareholder" |
| Domains, trademark registers | not checked | not checked |

## Recommendation

1. **For the post and the soft launch, keep "Elastic Objects"** as the name of a research prototype. The post's title does not use it, so a later change costs little.
2. **Do not publish to npm or register a domain under it.**
3. **If a library or a product comes out of this, call it Tillkeeper,** and use "multi-writer object" as the plain description. That names the narrow part that may have a user, and gives up nothing that we can claim today.
4. Rename before the public launch if you intend to build a product at all. A rename after a launch loses the links.
