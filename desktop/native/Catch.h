#import <Foundation/Foundation.h>
/// Runs a block and returns the reason if it raises an Objective-C exception, which Swift cannot catch.
NSString *_Nullable HarkCatch(void (NS_NOESCAPE ^_Nonnull block)(void));
